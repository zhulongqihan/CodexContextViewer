use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const PAGE_SIZE: usize = 20;

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

type DateRange<'a> = [Option<&'a str>; 2];

fn range(value: &Value) -> Result<DateRange<'_>, String> {
    let bounds = value.as_array().filter(|bounds| bounds.len() == 2).ok_or("invalid-date-range")?;
    let day = |point: usize| bounds[point].as_str().filter(|date| {
        date.len() == 10 && crate::collectors::unix_seconds(&format!("{date}T00:00:00Z")).is_some()
    });
    let from = day(0);
    let to = day(1);
    if (!bounds[0].is_null() && from.is_none()) || to.is_none() || from > to {
        return Err("invalid-date-range".into());
    }
    Ok([from, to])
}

fn includes(date: &Value, [from, to]: DateRange<'_>) -> bool {
    date.as_str().is_some_and(|at| date_matches(at,[from,to]))
}

fn date_matches(at: &str, [from, to]: DateRange<'_>) -> bool {
    from.is_none_or(|start| at >= start) && to.is_none_or(|end| at <= end)
}

fn source_matches(row: &Value, source: &str) -> bool {
    source == "all" || row["source"] == source
}

#[derive(Default, Clone)]
struct Usage {
    total: Option<u64>,
    input: Option<u64>,
    output: Option<u64>,
    cached: Option<u64>,
    requests: Option<u64>,
}

impl Usage {
    fn add(&mut self, row: &Value) {
        for (field, target) in [
            ("totalTokens", &mut self.total), ("inputTokens", &mut self.input),
            ("outputTokens", &mut self.output), ("cachedInputTokens", &mut self.cached),
            ("requests", &mut self.requests),
        ] {
            if let Some(observed) = row[field].as_u64() {
                *target = Some(target.unwrap_or_default().saturating_add(observed));
            }
        }
    }

    fn view(&self) -> Value {
        json!({"totalTokens":self.total,"inputTokens":self.input,"outputTokens":self.output,"cachedInputTokens":self.cached,"requests":self.requests})
    }
}

fn usage(data: &Value, query: &Value, source: &str) -> Result<Value, String> {
    let distribution_range = range(&query["range"])?;
    let heat_range = range(&query["heatRange"])?;
    let current = range(&query["currentRange"])?;
    let previous = range(&query["previousRange"])?;
    let dimension = if query["unit"] == "tier" { "tier" } else { "model" };
    let mut current_total = Usage::default();
    let mut previous_total = Usage::default();
    let mut distribution = BTreeMap::<Option<&str>, Usage>::new();
    let mut activity = BTreeMap::<&str, Usage>::new();
    let plans = rows(&data["quotaAccounts"]).iter().filter_map(|row| {
        row["accountId"].as_str().zip(row["planType"].as_str())
    }).collect::<BTreeMap<_, _>>();
    for row in rows(&data["days"]).iter().filter(|row| source_matches(row, source)) {
        let date = &row["date"];
        let totals = &row["totals"];
        if includes(date, current) { current_total.add(totals); }
        if includes(date, previous) { previous_total.add(totals); }
        if let Some(day) = date.as_str().filter(|_| includes(date, heat_range)) {
            activity.entry(day).or_default().add(totals);
        }
        if includes(date, distribution_range) {
            let group = if dimension == "tier" {
                row["accountId"].as_str().and_then(|id| plans.get(id).copied())
            } else { row["model"].as_str() };
            distribution.entry(group).or_default().add(totals);
        }
    }
    let include_cached = query["cache"] != false;
    let mut distribution = distribution.into_iter().filter(|(group, _)| group.is_some() || query["hideUnknown"] != true)
        .map(|(group, totals)| {
            let value = if include_cached { totals.total } else { totals.total.zip(totals.cached).map(|(total, cache)| total.saturating_sub(cache)) };
            (group, value)
        }).collect::<Vec<_>>();
    distribution.sort_by(|(left, a),(right, b)| b.cmp(a).then_with(|| left.cmp(right)));
    let other = distribution.iter().skip(8).filter_map(|(_, value)| *value).reduce(u64::saturating_add);
    let has_other = distribution.len() > 8;
    let mut groups = distribution.into_iter().take(8).map(|(group, value)| json!({"name":group,"value":value})).collect::<Vec<_>>();
    if has_other { groups.push(json!({"other":true,"value":other})); }
    Ok(json!({"summary":{"current":current_total.view(),"previous":previous_total.view()},
        "distribution":groups,"days":activity.into_iter().map(|(day, totals)| json!({"date":day,"totals":totals.view()})).collect::<Vec<_>>() }))
}

#[derive(Clone, Copy)]
struct Reading {
    value: f64,
    elapsed: Option<f64>,
}

fn aggregate(values: &[Reading], aggregation: &str) -> Option<f64> {
    if values.is_empty() { return None; }
    if aggregation == "efficiency" {
        let (weighted, elapsed) = values.iter().filter_map(|row| row.elapsed.map(|ms| (row.value * ms, ms)))
            .fold((0.0, 0.0), |(total, elapsed), (tokens, time)| (total + tokens, elapsed + time));
        return (elapsed > 0.0).then(|| weighted / elapsed);
    }
    if aggregation == "mean" {
        return Some(values.iter().map(|row| row.value).sum::<f64>() / values.len() as f64);
    }
    let mut ordered = values.iter().map(|row| row.value).collect::<Vec<_>>();
    ordered.sort_by(f64::total_cmp);
    Some((ordered[(ordered.len() - 1) / 2] + ordered[ordered.len() / 2]) / 2.0)
}

fn page(query: &Value, count: usize) -> (usize, usize) {
    let last = count.div_ceil(PAGE_SIZE).max(1);
    let current = query["page"].as_u64().and_then(|page| usize::try_from(page).ok()).unwrap_or(1).clamp(1, last);
    (current, last)
}

fn speed(data: &Value, query: &Value, source: &str) -> Result<Value, String> {
    let date_range = range(&query["range"])?;
    let (metric, timing) = match query["metric"].as_str() {
        Some("first") => ("timeToFirstTokenMs", true),
        Some("duration") => ("latencyMs", true),
        _ => ("tokensPerSecond", false),
    };
    let mut aggregation = query["aggregation"].as_str().unwrap_or("median");
    if timing && aggregation == "efficiency" { aggregation = "median"; }
    let mut bases = BTreeMap::<&str, usize>::new();
    let candidates = rows(&data["speed"]).iter().filter_map(|row| {
        if !source_matches(row, source) || !includes(&row["localDate"], date_range) { return None; }
        let model = row["model"].as_str()?;
        let date = row["localDate"].as_str()?;
        let reported = row[metric].as_f64().filter(|value| *value >= 0.0)?;
        let elapsed = row["latencyMs"].as_f64().filter(|value| *value > 0.0);
        if aggregation == "efficiency" && elapsed.is_none() { return None; }
        let basis = row[if timing { "scope" } else { "basis" }].as_str().unwrap_or("unspecified");
        *bases.entry(basis).or_default() += 1;
        Some((basis, model, date, Reading {value: if timing { reported / 1000.0 } else { reported }, elapsed}))
    }).collect::<Vec<_>>();
    let basis = query["basis"].as_str().filter(|value| bases.contains_key(value))
        .or_else(|| bases.iter().min_by_key(|(name, count)| (std::cmp::Reverse(**count), *name)).map(|(name, _)| *name));
    let mut by_model = BTreeMap::<&str, Vec<(&str, Reading)>>::new();
    for (method, model, date, reading) in candidates {
        if Some(method) == basis { by_model.entry(model).or_default().push((date, reading)); }
    }
    let mut count_rank = by_model.iter().map(|(&model, group)| (model, group.len())).collect::<Vec<_>>();
    count_rank.sort_by_key(|&(name, count)| (std::cmp::Reverse(count), name));
    let selected = query["models"].as_array().map(|models| models.iter().filter_map(Value::as_str).take(6).collect::<Vec<_>>())
        .unwrap_or_else(|| count_rank.iter().take(3).map(|&(model, _)| model).collect());
    let chart_days = rows(&data["speed"]).iter().filter_map(|row| row["localDate"].as_str())
        .filter(|day| date_matches(day, date_range)).collect::<BTreeSet<_>>();
    let start = chart_days.iter().rev().nth(365).copied();
    let series = selected.iter().filter_map(|&model| {
        let mut days = BTreeMap::<&str, Vec<Reading>>::new();
        for &(date, reading) in by_model.get(model)? {
            if start.is_none_or(|first| date >= first) { days.entry(date).or_default().push(reading); }
        }
        Some(json!({"model":model,"points":days.into_iter().filter_map(|(date, group)| aggregate(&group,aggregation).map(|reading|(date,reading))).collect::<Vec<_>>() }))
    }).collect::<Vec<_>>();
    let search = query["search"].as_str().unwrap_or_default().trim().to_lowercase();
    let mut ranking = by_model.iter().filter(|(model, _)| model.to_lowercase().contains(&search)).filter_map(|(&model, group)| {
        let value = aggregate(&group.iter().map(|&(_, item)| item).collect::<Vec<_>>(),aggregation)?;
        Some((model, value, group.len()))
    }).collect::<Vec<_>>();
    ranking.sort_by(|(left, a, ac), (right, b, bc)| {
        let order = if query["sort"] == "samples" { bc.cmp(ac) } else if timing { a.total_cmp(b) } else { b.total_cmp(a) };
        order.then_with(|| bc.cmp(ac)).then_with(|| left.cmp(right))
    });
    let (current, last) = page(query, ranking.len());
    let (start, take) = if query["export"] == true { (0, 4_000) } else { ((current - 1) * PAGE_SIZE, PAGE_SIZE) };
    Ok(json!({"speedReport":{"basis":basis,"methods":bases.keys().collect::<Vec<_>>(),
        "sampleCount":basis.and_then(|basis| bases.get(basis)).copied().unwrap_or(0),
        "models":count_rank.iter().take(240).map(|&(model,_)|model).chain(selected.iter().copied().filter(|model| !count_rank.iter().take(240).any(|&(name,_)| name == *model))).collect::<Vec<_>>(),
        "selected":selected,"series":series,"page":current,"lastPage":last,
        "rank":ranking.into_iter().skip(start).take(take).map(|(model,value,count)|json!({"model":model,"value":value,"count":count})).collect::<Vec<_>>()}}))
}

fn insights(data: &Value, query: &Value, source: &str) -> Result<Value, String> {
    let current = range(&query["currentRange"])?;
    let previous = range(&query["previousRange"])?;
    let overall = [previous[0], current[1]];
    let mut current_total = Usage::default();
    let mut previous_total = Usage::default();
    for row in rows(&data["days"]).iter().filter(|row|source_matches(row,source)) {
        if includes(&row["date"],current) { current_total.add(&row["totals"]); }
        if includes(&row["date"],previous) { previous_total.add(&row["totals"]); }
    }
    let mut counters = BTreeMap::<&str, BTreeMap<&str, u64>>::new();
    for row in rows(&data["eventDays"]).iter().filter(|row|source_matches(row,source) && includes(&row["date"],overall)) {
        if let (Some(kind), Some(name), Some(count)) = (row["kind"].as_str(),row["name"].as_str(),row["count"].as_u64()) {
            let count_total = counters.entry(kind).or_default().entry(name).or_default();
            *count_total = count_total.saturating_add(count);
        }
    }
    let ranked = |kind| {
        let mut group = counters.get(kind).into_iter().flatten().collect::<Vec<_>>();
        group.sort_by(|(left,a),(right,b)| b.cmp(a).then_with(||left.cmp(right)));
        group.into_iter().take(6).map(|(name,count)|json!({"name":name,"count":count})).collect::<Vec<_>>()
    };
    let search = query["search"].as_str().unwrap_or_default().trim().to_lowercase();
    let date = query["date"].as_str();
    let mut archive = rows(&data["sessions"]).iter().filter(|row| {
        source_matches(row, source) && date.is_none_or(|day| row["localDate"] == day)
            && (search.is_empty() || ["project","preview","model"].iter().any(|&field|
                row[field].as_str().is_some_and(|text| text.to_lowercase().contains(&search))))
    }).collect::<Vec<_>>();
    let field = match query["sort"].as_str() {
        Some("total") => Some("totalTokens"),
        Some("cost") => Some("estimatedUsd"),
        _ => None,
    };
    if let Some(field) = field {
        archive.sort_by(|a,b| b["totals"][field].as_f64().unwrap_or(-1.0).total_cmp(&a["totals"][field].as_f64().unwrap_or(-1.0)));
    }
    let count = archive.len();
    let (current, last) = page(query,count);
    Ok(json!({"summary":{"current":current_total.view(),"previous":previous_total.view()},
        "tools":ranked("tool"),"commands":ranked("command"),"skills":ranked("skill"),
        "archive":{"items":archive.into_iter().skip((current - 1) * PAGE_SIZE).take(PAGE_SIZE).collect::<Vec<_>>(),
            "page":current,"lastPage":last,"count":count,"truncated":data["archiveTruncated"] == true,
            "indexedCount":data["indexedSessions"]}
    }))
}

pub(super) fn page_view(data: &Value, route: &str, query: &Value, revision: u64) -> Result<Value, String> {
    if !query.is_object() || query.to_string().len() > 6_144
        || query["search"].as_str().is_some_and(|search| search.chars().count() > 200)
        || !matches!(route, "analytics" | "speed" | "quota" | "insights") {
        return Err("invalid-analytics-query".into());
    }
    if data.is_null() { return Ok(json!({"loading": true})); }
    if query["knownRevision"].as_u64() == Some(revision) { return Ok(json!({"unchanged":true,"revision":revision})); }
    let source = query["source"].as_str().filter(|source| matches!(*source,"all"|"desktop"|"cli"))
        .unwrap_or("all");
    let mut result = match route {
        "analytics" => usage(data,query,source)?,
        "speed" => speed(data,query,source)?,
        "insights" => insights(data,query,source)?,
        "quota" => json!({"quotaAccounts":data["quotaAccounts"]}),
        _ => unreachable!(),
    };
    result["revision"] = json!(revision);
    result["coverage"] = json!(if data["coverage"] == "partial"
        || (route == "speed" && data["speedTruncated"] == true)
        || (matches!(route,"analytics"|"insights") && data["dayBucketsTruncated"] == true) { "partial" } else { "complete" });
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_pages_and_rankings_follow_the_same_local_range_and_source() {
        let sessions = (0..56).map(|id| json!({"threadId":id,
            "project":if id==42{"Find this archive"}else{"Fixture archive"},
            "sampledAt":"2026-12-01T16:30:00Z","localDate":"2026-12-02","source":"desktop"})).collect::<Vec<_>>();
        let data = json!({
            "indexedSessions":2_001,"archiveTruncated":true,"sessions":sessions,
            "days":[{"date":"2026-12-02","source":"desktop","totals":{"totalTokens":0,"requests":1}},
                {"date":"2026-12-02","source":"cli","totals":{"totalTokens":4000,"requests":1}}],
            "eventDays":[{"date":"2026-12-02","source":"desktop","kind":"tool","name":"included","count":2},
                {"date":"2026-11-11","source":"desktop","kind":"tool","name":"outside range","count":99},
                {"date":"2026-12-02","source":"cli","kind":"tool","name":"outside source","count":99}]
        });
        let mut query = json!({"source":"desktop","page":2,"date":"2026-12-02",
            "currentRange":["2026-11-26","2026-12-02"],"previousRange":["2026-11-19","2026-11-25"]});
        let result = page_view(&data,"insights",&query,4).unwrap();
        assert_eq!(result["summary"]["current"]["totalTokens"],0);
        assert_eq!(result["summary"]["previous"]["totalTokens"],Value::Null);
        assert_eq!(result["tools"],json!([{"name":"included","count":2}]));
        assert_eq!(result["archive"]["items"].as_array().unwrap().len(),20);
        assert_eq!(result["archive"]["items"][0]["threadId"],20);
        assert_eq!(result["archive"]["truncated"],true);
        query["search"] = json!("Find this");
        assert_eq!(page_view(&data,"insights",&query,4).unwrap()["archive"]["items"][0]["threadId"],42);
        query["knownRevision"] = json!(4);
        assert_eq!(page_view(&data,"insights",&query,4).unwrap(),json!({"unchanged":true,"revision":4}));
    }

    #[test]
    fn speed_pages_use_one_basis_and_export_preserves_sort_without_raw_samples() {
        let sample = |model: &str, date:&str, basis:&str, value| json!({"model":model,"localDate":date,
            "basis":basis,"tokensPerSecond":value,"latencyMs":850,"scope":"turn","source":"desktop"});
        let data = json!({"speed":[sample("model A","2026-12-02","client-observed-turn",20),
            sample("model A","2026-11-30","client-observed-turn",40),sample("model B","2026-12-02","client-observed-turn",60),
            sample("model C","2026-12-02","reported-rate",100)]});
        let mut query = json!({"source":"desktop","range":["2026-11-26","2026-12-02"],"metric":"speed","aggregation":"median",
            "models":["model A"],"sort":"samples"});
        let report = page_view(&data,"speed",&query,3).unwrap();
        assert!(report.get("speed").is_none());
        let report = &report["speedReport"];
        assert_eq!(report["sampleCount"],3);
        assert_eq!(report["rank"][0],json!({"model":"model A","value":30.0,"count":2}));
        assert_eq!(report["series"][0]["points"],json!([["2026-11-30",40.0],["2026-12-02",20.0]]));
        query["sort"] = json!("metric");
        query["export"] = json!(true);
        assert_eq!(page_view(&data,"speed",&query,3).unwrap()["speedReport"]["rank"][0]["model"],"model B");
    }
}
