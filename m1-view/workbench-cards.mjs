import {rolloutKey, rolloutLabel} from "./workbench-labels.mjs";
import {requestSelection} from "./panel.mjs";
import {compactTokens, precisionReading, usdReading} from "./readings.mjs";

export const pills = [
  ["user","countsUser","anatomy"], ["files","countsFiles","files"], ["tools","countsTools","anatomy"],
  ["commands","countsCommands","commands"], ["changes","countsChanges","changes"], ["agents","countsAgents","agents"],
];
export const escape = value => String(value ?? "").replace(/[&<>"']/g, part => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[part]);
const array = value => Array.isArray(value) ? value : [];
const number = value => typeof value === "number" && Number.isFinite(value);
const total = (rows, prop) => {
  const known = rows.map(row => row?.[prop]).filter(number);
  return known.length ? known.reduce((a,b) => a + b,0) : null;
};
const uuid = /^[a-zA-Z0-9_-]{1,90}$/;
const turnOf = event => event?.turn ?? event?.turnId;
const itemKey = event => String(event?.sequence ?? event?.id ?? "");
const stamp = value => typeof value === "number" ? value * (value < 1e11 ? 1000 : 1) : Date.parse(value ?? "");
const byRecent = (left,right) => (stamp(right.at ?? right.sampledAt) || 0) - (stamp(left.at ?? left.sampledAt) || 0);
const sentence = (t,key,args) => Object.entries(args).reduce((value,[name,text]) => value.replaceAll("{"+name+"}",String(text)),t(key));
export function formatters(locale) {
  const quantities = new Intl.NumberFormat(locale,{maximumFractionDigits:1});
  const decimals = new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const rates = new Intl.NumberFormat(locale,{style:"currency",currency:"USD",maximumFractionDigits:12});
  const date = new Intl.DateTimeFormat(locale,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"});
  return {
    num: value => number(value) ? quantities.format(value) : "—",
    money: value => number(value) ? rates.format(value) : "—",
    usd: (value, compact) => usdReading(value,locale,compact),
    pct: value => number(value) ? "" + decimals.format(value) + "%" : "—",
    ms: value => number(value) ? decimals.format(value >= 1000 ? value / 1000 : value) + (value >= 1000 ? " s" : " ms") : "—",
    rate: value => number(value) ? decimals.format(value) + " tok/s" : "—",
    compact: value => number(value) ? Math.abs(value) >= 1e6 ? quantities.format(value / 1e6) + "M" : Math.abs(value) >= 1000 ? quantities.format(value / 1000) + "K" : quantities.format(value) : "—",
    bytes: value => number(value) ? value >= 1024 ** 2 ? quantities.format(value / 1024 ** 2) + " MiB" : value >= 1024 ? quantities.format(value / 1024) + " KiB" : quantities.format(value) + " B" : "—",
    time: value => {
      const at = number(value) ? new Date(value * (value < 1e11 ? 1000 : 1)) : new Date(value ?? "invalid");
      return Number.isFinite(+at) ? date.format(at) : "—";
    },
  };
}
const usageFor = snapshot => snapshot.identity?.usage ?? snapshot.usage ?? {};
const activityFor = snapshot => snapshot.identity?.activity ?? snapshot.activity ?? {};
const diagFor = snapshot => snapshot.diagnostics ?? snapshot.identity?.diagnostics ?? {};

const categoryName = rolloutLabel;
const eventLabel = (row,t) => row.tool && row.label === row.tool ? row.tool : rolloutLabel(row.label ?? row.category,t);
const numericColumns = new Set(["estimated","total","apiCost","savings","consumed","output"]);
function outputRows(rows, names, render, t) {
  if (!rows.length) return `<p class="wb-empty">${escape(t("noMatch"))}</p>`;
  const columns = names.map(name => ({label:escape(t(name)), numeric:numericColumns.has(name) ? " data-numeric" : ""}));
  return `<div class="wb-table-wrap"><table><thead><tr>${columns.map(({label,numeric}) => `<th scope="col"${numeric}>${label}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr${itemKey(row) ? ` data-key="row-${escape(itemKey(row))}"` : ""}>${render(row).map((cell,index) => `<td data-label="${columns[index].label}"${columns[index].numeric}>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function select(t,key,filter,choices,chosen) {
  return `<label><span>${escape(t(key))}</span><select data-filter="${escape(filter)}">${choices.map(([id,label]) => `<option value="${escape(id)}"${String(id) === String(chosen) ? " selected" : ""}>${escape(label)}</option>`).join("")}</select></label>`;
}
function search(t,key,filter,value) {
  return `<label><span>${escape(t(key))}</span><input type="search" data-filter="${escape(filter)}" value="${escape(value)}"></label>`;
}
function choice(t, filter, values, selected) {
  return `<div class="wb-segments" role="group" aria-label="${escape(t("grouping"))}">${values.map(([id,label]) =>
    `<button type="button" data-action="choice" data-filter-key="${escape(filter)}" data-value="${escape(id)}" aria-pressed="${selected === id}">${escape(t(label))}</button>`).join("")}</div>`;
}
function eventButton(t,row) {
  const key = itemKey(row);
  return key && uuid.test(key) ? `<button class="wb-inline" type="button" data-action="open-event" data-value="${escape(key)}">${escape(t("showDetails"))}</button>` : "—";
}
function turnButton(t,row,action="open-turn") {
  const turn = turnOf(row);
  return Number.isInteger(Number(turn)) && Number(turn)>0
    ? `<button class="wb-inline" type="button" data-action="${action}" data-value="${escape(turn)}">${escape(sentence(t,"openTurn",{n:turn}))}</button>` : "";
}
function jumpButton(t,target,value,label) {
  return `<button class="wb-inline" type="button" data-action="jump" data-target="${target}" data-value="${escape(value)}">${escape(t(label))}</button>`;
}
const reported = (value,formatted,t) => number(value) ? formatted : t("notReported");
function price(value,f,t,unknown="notReported",compact=true) {
  return number(value) ? f.usd(value,compact) : `<span class="wb-tag is-muted">${escape(t(unknown))}</span>`;
}
const tokenReading = (value,f,t) => number(value) ? `<span class="ccv-value">${f.num(value)}</span>` : escape(t("notReported"));
function activityList(rows,rowMarkup,t) {
  return rows.length ? `<ul class="wb-activity-list">${rows.map(rowMarkup).join("")}</ul>` : `<p class="wb-empty">${escape(t("noMatch"))}</p>`;
}
function qmatch(query, ...parts) {
  const needle = String(query ?? "").trim().toLocaleLowerCase();
  return !needle || parts.some(part => String(part ?? "").toLocaleLowerCase().includes(needle));
}
function definition(t, entries) {
  return `<dl class="wb-definitions">${entries.map(([key,value]) => `<div><dt>${escape(t(key))}</dt><dd>${escape(value ?? "—")}</dd></div>`).join("")}</dl>`;
}
function metrics(t, entries) {
  return `<dl class="wb-metrics">${entries.map(([key,value]) => `<div><dt>${escape(t(key))}</dt><dd>${escape(value ?? "—")}</dd></div>`).join("")}</dl>`;
}
function pagination(t,name,size,length,chosen=0) {
  const max = Math.max(0,Math.ceil(length / size) - 1);
  const page = Math.min(max,Math.max(0,Number.isInteger(chosen) ? chosen : 0));
  return {from:page * size, controls:max ? `<nav class="wb-pager" aria-label="${escape(t("page"))}"><button type="button" data-action="page" data-filter-key="${name}" data-value="${page-1}" ${page === 0 ? "disabled" : ""}>${escape(t("previous"))}</button><span>${page+1} / ${max+1}</span><button type="button" data-action="page" data-filter-key="${name}" data-value="${page+1}" ${page === max ? "disabled" : ""}>${escape(t("next"))}</button></nav>` : ""};
}

function overview(snapshot, d, u, t, f) {
  const consumed = u.contextTokens;
  const limit = u.contextWindow;
  const hasRatio = number(consumed) && number(limit) && limit > 0;
  const remaining = Math.max(0, limit-consumed);
  const left = hasRatio ? precisionReading(sentence(t,"contextLeft",{n:compactTokens(remaining)}),sentence(t,"contextLeft",{n:f.num(remaining)})) : escape(t("notReported"));
  return `<div class="wb-overview-summary"><div class="wb-headline-metric"><span>${escape(t("contextLabel"))}</span><strong>${hasRatio ? f.pct(consumed / limit * 100) : escape(t("notReported"))}</strong><div>${left}</div>
    ${hasRatio ? `<progress value="${Math.min(consumed,limit)}" max="${limit}" aria-label="${escape(t("consumed"))}"></progress>` : ""}</div>
    ${metrics(t,[["consumed",hasRatio ? `${f.num(consumed)} / ${f.num(limit)}` : reported(consumed,f.num(consumed),t)],["sessionTotal",reported(u.totalTokens,f.num(u.totalTokens) + " Token",t)],["sampling",f.time(u.sampledAt ?? snapshot.sampledAt)]])}</div>
    <div class="wb-pills">${pills.map(([key,label,target]) =>
      `<button class="wb-pill" data-action="jump" data-value="${key}" data-target="${target}" type="button"><span>${escape(t(label))}</span><strong>${f.num(d.counts?.[key])}</strong></button>`).join("")}</div>`;
}

function efficiency(a,d,t,f) {
  const samples = array(a.speedSamples);
  const timed = [...samples].sort(byRecent);
  const newest = timed[0] && Number.isFinite(stamp(timed[0].sampledAt)) ? timed[0] : a.speed;
  const lastTurn = array(d.turns).filter(turn => turn.completedAt).sort((a,b) => Number(turnOf(b))-Number(turnOf(a)))[0];
  const noEarlier = Number.isFinite(stamp(lastTurn?.completedAt)) && Number.isFinite(stamp(newest?.sampledAt)) && stamp(lastTurn.completedAt) > stamp(newest.sampledAt);
  const s = noEarlier ? lastTurn : newest ?? lastTurn ?? {};
  const names = {"client-observed-turn":"observedRate","logged-turn-duration":"reportedTiming","reported-rate":"reportedRate"};
  const withWait = s.basis === "client-observed-turn" || s.basis === "logged-turn-duration";
  const comparable = samples.filter(row => number(row.tokensPerSecond) && row.basis === s.basis && row.scope === s.scope && row.model === s.model).length;
  const label = s.basis === "reported-rate" ? t("reportedRate") : t("averageLatest");
  return `<div class="wb-card-lead"><span>${escape(label)}</span><strong${number(s.tokensPerSecond) ? ' class="ccv-value"' : ""}>${escape(reported(s.tokensPerSecond,f.rate(s.tokensPerSecond),t))}</strong>${number(s.tokensPerSecond) && withWait ? `<small>${escape(t("waitIncluded"))}</small>` : ""}</div>`
    + metrics(t,[["ttft",f.ms(s.timeToFirstTokenMs)],["duration",f.ms(s.latencyMs ?? s.durationMs)],["model",s.model ?? a.model ?? t("notReported")]])
    + (s.basis && names[s.basis] ? definition(t,[["basis",t(names[s.basis])],["sampleCount",f.num(comparable)]]) : "");
}

function pointsMarkup(values, {t,f, timeOverlay, grouped, selected}) {
  if (!values.length) return `<p class="wb-empty">${escape(t("noRows"))}</p>`;
  const max = Math.max(1,...values.map(row => row.value));
  const min = Math.min(0,...values.map(row => row.value));
  const factor = 10 ** Math.floor(Math.log10((max-min) / 3));
  const magnitude = (max-min) / (3*factor);
  const interval = Math.max(1,([1,2,2.5,5,10].find(mark => mark >= magnitude) ?? 10)*factor);
  const upper = Math.ceil(max / interval)*interval;
  const lower = Math.floor(min / interval)*interval;
  const width = 560, height = 140, left = 64, right = 15, top = 13, bottom = 25;
  const positions = values.map(row => grouped ? Number(turnOf(row)) : stamp(row.at));
  const domain = positions.every(Number.isFinite) && positions.at(-1) > positions[0];
  const x = index => left + (domain ? (positions[index]-positions[0])/(positions.at(-1)-positions[0]) : index / Math.max(1,values.length-1)) * (width - left - right);
  const y = value => top + (1 - (value-lower)/(upper-lower)) * (height-top-bottom);
  const maxTime = Math.max(1,...values.map(row => row.duration ?? 0));
  const points = values.map((row,index) => `${x(index)},${y(row.value)}`).join(" ");
  const yLabels = Array.from({length:Math.round((upper-lower)/interval)+1},(_,i)=>lower+i*interval);
  const axis = row => grouped ? sentence(t,"openTurn",{n:turnOf(row)}) : f.time(row.at);
  return `<figure class="wb-trend"><svg role="group" viewBox="0 0 ${width} ${height}" aria-label="${escape(t("trend"))}">${yLabels.map(v =>
    `<line class="wb-gridline" x1="${left}" x2="${width-right}" y1="${y(v)}" y2="${y(v)}"></line><text x="${left-7}" y="${y(v)+4}" text-anchor="end">${f.compact(v)}</text>`).join("")}
    ${timeOverlay ? values.map((row,i) => number(row.duration) ? `<line class="wb-duration-line" x1="${x(i)}" x2="${x(i)}" y1="${height-bottom}" y2="${height-bottom-(height-top-bottom)*row.duration/maxTime}"><title>${escape(t("duration"))} ${f.ms(row.duration)}</title></line>` : "").join("") : ""}
    ${values.map((row,i) => row.compaction ? `<line class="wb-compaction-line" x1="${x(i)}" x2="${x(i)}" y1="${top}" y2="${height-bottom}"><title>${escape(t("compaction"))}</title></line>` : "").join("")}
    <polyline class="wb-trend-line" points="${points}"></polyline>
    ${values.map((row,i) => {
      const turn = Number(turnOf(row));
      const pickable = Number.isInteger(turn) && turn>0;
      const focused = pickable && String(turn) === String(selected);
      const title = [pickable ? sentence(t,"openTurn",{n:turn}) : "",f.time(row.at),f.num(row.value)+" Token"].filter(Boolean).join(" · ");
      return `<circle class="wb-trend-point${focused ? " is-selected" : ""}" data-key="point-${row.step ?? i}" cx="${x(i)}" cy="${y(row.value)}" r="${focused ? 6 : 4}"${pickable ? ` data-action="open-turn" data-value="${turn}" role="button" tabindex="0" aria-label="${escape(title)}"` : ""}><title>${escape(title)}</title></circle>`;
    }).join("")}
    <text x="${left}" y="${height-5}">${escape(axis(values[0]))}</text>${values.length>1 ? `<text text-anchor="end" x="${width-right}" y="${height-5}">${escape(axis(values.at(-1)))}</text>` : ""}</svg>
    <figcaption>${[t(grouped ? "axisTurn" : "axisTime"),...(timeOverlay ? [t("durationOverlay")] : []),...(values.some(row => row.compaction) ? [t("compaction")] : [])].map(escape).join(" · ")}</figcaption></figure>`;
}

function trend(d,a,filters,t,f) {
  const grouped = filters.trendGroup !== "step";
  const trail = array(d.trend);
  const turnData = new Map(array(d.turns).map(row => [String(turnOf(row)),row]));
  const distinct = new Map();
  for (const point of trail) {
    const key = String(turnOf(point));
    distinct.set(key,{...point,compaction:Boolean(point.compaction || distinct.get(key)?.compaction)});
  }
  const rows = (grouped ? [...distinct.values()] : trail).slice(-72);
  const speed = new Map(array(a.speedSamples).map(row => [String(turnOf(row)),row]));
  const showDelta = filters.trendMetric === "delta";
  const values = rows.flatMap((row,index) => {
    const value = showDelta ? row.deltaTokens ?? (number(row.contextTokens) && number(rows[index-1]?.contextTokens) ? row.contextTokens-rows[index-1].contextTokens : null) : row.contextTokens;
    return number(value) ? [{...row,value,duration:row.latencyMs ?? turnData.get(String(turnOf(row)))?.durationMs ?? speed.get(String(turnOf(row)))?.latencyMs}] : [];
  });
  return `<div class="wb-filters">${choice(t,"trendMetric",[["total","absolute"],["delta","change"]],showDelta ? "delta" : "total")}
    ${choice(t,"trendGroup",[["step","step"],["turn","turn"]],grouped ? "turn" : "step")}
    <label class="wb-check"><input type="checkbox" data-filter="trendTiming" ${filters.trendTiming ? "checked" : ""}>${escape(t("durationOverlay"))}</label></div>
    ${pointsMarkup(values,{t,f,timeOverlay:filters.trendTiming,grouped,selected:filters.trendTurn})}`;
}

function anatomy(d,filters,t,f) {
  const context = d.context ?? {};
  const catalog = array(context.categories);
  const allEntries = array(context.entries);
  const selected = filters.anatomyCategory ?? "";
  const matchesCategory = category => !selected || rolloutKey(category) === rolloutKey(selected);
  const filtered = allEntries.filter(row => matchesCategory(row.category)
    && qmatch(filters.anatomySearch,eventLabel(row,t),categoryName(row.category,t),row.sequence,turnOf(row)));
  if (filters.anatomySort === "size" || !filters.anatomySort && filters.anatomyView !== "slices") filtered.sort((left,right) => (right.estimatedTokens ?? -1) - (left.estimatedTokens ?? -1));
  else filtered.sort((left,right) => (left.sequence ?? 0) - (right.sequence ?? 0));
  const tree = filters.anatomyView !== "slices";
  const byCategory = filtered.reduce((result,row) => result.set(row.category,[...(result.get(row.category) ?? []),row]),new Map());
  const entries = rows => outputRows(rows,["row","turn","time","estimated","details"],row =>
    [escape(eventLabel(row,t)),turnButton(t,row),f.time(row.at),reported(row.estimatedTokens,f.num(row.estimatedTokens),t),eventButton(t,row)],t);
  const page = pagination(t,"anatomyPage",12,filtered.length,filters.anatomyPage);
  const categoryRows = catalog.filter(row => byCategory.has(row.category) || (!filters.anatomySearch && !filters.anatomyCategory))
    .sort((left,right)=>(right.estimatedTokens ?? -1)-(left.estimatedTokens ?? -1));
  const options = [...new Set(catalog.map(row => rolloutKey(row.category)))];
  if (selected && !options.includes(rolloutKey(selected))) options.push(rolloutKey(selected));
  const treeBody = categoryRows.length ? categoryRows.map((cat,index) => {
    const available = byCategory.get(cat.category) ?? [];
    const visible = available.slice(0,8);
    const label = sentence(t,"shownCount",{shown:f.num(visible.length),total:f.num(filters.anatomySearch ? available.length : cat.count ?? available.length)});
    return `<details class="wb-tree-node" data-key="tree-${escape(cat.category)}" data-tree-key="${escape(cat.category)}" ${selected && matchesCategory(cat.category) || (filters.anatomyCategory === undefined && index === 0) ? "open" : ""}>
    <summary><strong>${escape(categoryName(cat.category,t))}</strong><span>${number(cat.estimatedTokens) ? f.compact(cat.estimatedTokens)+" Token · " : ""}${escape(label)}</span></summary>${entries(visible)}</details>`;
  }).join("") : entries(filtered.slice(0,12));
  const largest = categoryRows.find(cat => number(cat.estimatedTokens));
  const turns = [...new Set(allEntries.map(turnOf).filter(number))].sort((a,b)=>b-a);
  const groupSum = turn => total(allEntries.filter(row=>turnOf(row)===turn && row.category===largest?.category),"estimatedTokens");
  const latest = groupSum(turns[0]), previous = groupSum(turns[1]);
  const delta = number(latest) && number(previous) ? latest-previous : null;
  const headline = largest ? definition(t,[["sourceLargest",`${categoryName(largest.category,t)} · ${f.compact(largest.estimatedTokens)} Token`]])
    + (number(delta) ? `<p class="wb-hint">${escape(sentence(t,"sourceDelta",{turn:turns[0]}))} · ${delta>=0?"+":""}${f.compact(delta)} Token</p>` : "") : "";
  return `<div class="wb-filters">${choice(t,"anatomyView",[["tree","tree"],["slices","slices"]],tree ? "tree" : "slices")}
    ${select(t,"category","anatomyCategory",[["",t("all")],...options.map(key => [key,categoryName(key,t)])],selected && rolloutKey(selected))}
    ${select(t,"sort","anatomySort",[["sequence",t("sequence")],["size",t("estimated")]],filters.anatomySort ?? (tree ? "size" : "sequence"))}</div>
    <div class="wb-filters wb-search-line">${search(t,"search","anatomySearch",filters.anatomySearch)}</div>
    ${headline}
    ${tree ? treeBody : entries(filtered.slice(page.from,page.from+12)) + page.controls}
    ${definition(t,[["uncovered",reported(context.unattributedTokens,f.num(context.unattributedTokens),t)]])}
    <p class="wb-hint">${escape(t("estimatedNote"))}</p>`;
}

function trace(d,filters,t,f) {
  const events = array(d.trace);
  const cats = [...new Set(events.map(row => row.category).filter(Boolean))];
  const matches = row => (!filters.traceCategory || filters.traceCategory === row.category)
    && qmatch(filters.traceSearch,eventLabel(row,t),categoryName(row.category,t),turnOf(row),row.sequence);
  const rows = events.filter(matches);
  const mode = filters.traceGroup ?? "turn";
  if (mode === "duration") rows.sort((a,b) => (b.durationMs ?? -1)-(a.durationMs ?? -1));
  else rows.sort((a,b) => (turnOf(b) ?? 0)-(turnOf(a) ?? 0) || (b.sequence ?? 0)-(a.sequence ?? 0));
  const groupBy = (entries,keyOf) => {
    const groups = new Map();
    for (const row of entries) {
      const key = keyOf(row);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    return [...groups];
  };
  const calls = mode === "call" ? groupBy([...events].reverse(),row=>row.callId ?? "event-"+itemKey(row))
    .filter(([,rows]) => rows.some(matches)) : [];
  const page = pagination(t,"tracePage",mode === "call" ? 5 : 10,mode === "call" ? calls.length : rows.length,filters.tracePage);
  const groups = mode === "call" ? calls.slice(page.from,page.from+5) : groupBy(rows.slice(page.from,page.from+10),row=>mode==="turn" ? String(turnOf(row) ?? "") : "");
  const list = entries => activityList(entries,row => {
    const bad = isBadCommand(row);
    const slow = number(row.durationMs) && row.durationMs >= 2_000;
    const knownStatus = row.status && !["observed","unknown"].includes(row.status) ? categoryName(row.status,t) : null;
    const parts = [[t("status"),knownStatus],[t("duration"),number(row.durationMs) ? f.ms(row.durationMs) : null],[t("exitCode"),number(row.exitCode) ? f.num(row.exitCode) : null]].filter(([,value])=>value!==null);
    const activity = `<strong>${escape(eventLabel(row,t))}</strong>${bad ? `<span class="wb-status--bad">${escape(t("failed"))}</span>` : slow ? `<span class="wb-status--slow">${escape(t("slowItem"))}</span>` : ""}`;
    return `<li class="wb-record" data-key="trace-${escape(itemKey(row))}">
      ${parts.length ? `<details class="wb-inline-event" data-key="trace-details-${escape(itemKey(row))}"><summary class="wb-record-main">${activity}</summary><dl class="wb-definitions">${parts.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl></details>` : `<div class="wb-record-main">${activity}</div>`}
      <div class="wb-record-meta">${escape([row.at ? f.time(row.at) : null,categoryName(row.category,t),number(row.durationMs) ? f.ms(row.durationMs) : null].filter(Boolean).join(" · "))}${turnButton(t,row)}</div></li>`;
  },t);
  return `<div class="wb-filters">${select(t,"eventGroup","traceGroup",[["turn",t("groupsByTurn")],["duration",t("groupsByDuration")],["call",t("groupsByCall")]],mode)}
  ${select(t,"category","traceCategory",[["",t("all")],...cats.map(id => [id,categoryName(id,t)])],filters.traceCategory ?? "")}${search(t,"search","traceSearch",filters.traceSearch)}</div>
  ${groups.length ? groups.map(([key,entries]) => {
    const label = mode === "turn" && Number(key)>0 ? sentence(t,"openTurn",{n:key}) : mode === "call" && entries[0]?.callId ? entries.find(row=>row.tool)?.tool ?? t("call") : "";
    return `<section data-key="trace-group-${escape(key)}">${label ? `<h3 class="wb-group">${escape(label)}</h3>` : ""}${list(entries)}</section>`;
  }).join("") : list([])}
  ${page.controls}`;
}

function missingPrice(row) {
  return ["model-price-unknown","cache-write-price-unknown"].includes(row?.unpricedReason) ? "missingRate" : "notReported";
}

function usage(a,d,t,f) {
  const latest = [...array(a.requests)].sort(byRecent)[0];
  const describe = (key,row,caption,unknown)=>{
    const costNote = [row.unpricedRequests ? `${t("unpriced")} ${f.num(row.unpricedRequests)}` : "",
      row.requestsMissingUsage ? `${t("notReported")} ${f.num(row.requestsMissingUsage)}` : ""].filter(Boolean).join(" · ");
    return `<section class="wb-workload" data-key="${key}">
      <h3>${escape(t(key))}</h3>${caption ? `<p>${escape(caption)}</p>` : ""}
      ${metrics(t,[["input",reported(row.inputTokens,f.num(row.inputTokens),t)],["cachedPart",reported(row.cachedInputTokens,f.num(row.cachedInputTokens),t)],["output",reported(row.outputTokens,f.num(row.outputTokens),t)],["tokenSum",reported(row.totalTokens,f.num(row.totalTokens),t)]])}
      <div class="wb-cost-line"><span>${escape(t("apiCost"))}</span>${price(row.estimatedUsd,f,t,unknown)}${costNote ? `<small>${escape(costNote)}</small>` : ""}</div></section>`;
  };
  const observed = d.usageScopes ?? {};
  const request = latest;
  const caption = request ? [request.model,request.at ? f.time(request.at) : null].filter(Boolean).join(" · ") :
    observed.sampledAt ? f.time(observed.sampledAt) : "";
  const hasLedgerTotals = Boolean(a.totals?.requests || number(a.totals?.estimatedUsd) || number(a.totals?.totalTokens));
  const totals = hasLedgerTotals ? a.totals : observed.sessionTotal ?? a.totals ?? {};
  return `<div class="wb-workloads">${describe("recentRequest",request ?? observed.recentRequest ?? {},caption,missingPrice(request))}
    ${describe("sessionTotal",totals,"",totals.missingRateRequests > 0 ? "missingRate" : "notReported")}</div>
    <div class="wb-card-actions"><small>${escape(t("apiEstimateHint"))}</small>${jumpButton(t,"request-cost","cost","priceDetails")}</div>`;
}

function requestCost(a,filters,t,f) {
  const all = array(a.requests);
  const rows = all.filter(row => (!filters.costModel || filters.costModel === row.model)
    && (filters.costPrice === "priced" ? number(row.estimatedUsd) : filters.costPrice === "missing" ? missingPrice(row) === "missingRate" && !number(row.estimatedUsd) :
      filters.costPrice === "not-reported" ? missingPrice(row) === "notReported" && !number(row.estimatedUsd) : true));
  if (filters.costSort === "cost") rows.sort((a,b)=>(b.estimatedUsd ?? -1)-(a.estimatedUsd ?? -1)||byRecent(a,b));
  else rows.sort(byRecent);
  const models = [...new Set(all.map(row=>row.model).filter(Boolean))].sort();
  const totals = a.totals ?? {};
  const cost = totals.estimatedUsd;
  const saved = totals.cacheSavingsUsd;
  const share = number(cost) && number(saved) && cost+saved > 0 ? saved/(cost+saved)*100 : null;
  const page = pagination(t,"costPage",6,rows.length,filters.costPage);
  return `<h3 class="wb-group">${escape(t("sessionTotal"))}</h3><dl class="wb-metrics">
    <div><dt>${escape(t("apiCost"))}</dt><dd>${price(cost,f,t,totals.missingRateRequests > 0 ? "missingRate" : "notReported")}</dd></div>
    <div><dt>${escape(t("savings"))}</dt><dd>${price(saved,f,t)}</dd></div>
    <div><dt>${escape(t("share"))}</dt><dd>${escape(reported(share,f.pct(share),t))}</dd></div>
    <div><dt>${escape(t("unpriced"))}</dt><dd>${escape(reported(totals.unpricedRequests,f.num(totals.unpricedRequests),t))}</dd></div></dl>
    <p class="wb-hint">${escape(t("apiEstimateHint"))}${number(totals.pricedRequests) && number(totals.requests) ? ` ${escape(t("billed"))} ${f.num(totals.pricedRequests)} / ${f.num(totals.requests)}` : ""}</p>
    <h3 class="wb-group">${escape(t("requests"))}</h3><div class="wb-filters">
    ${select(t,"model","costModel",[["",t("allModels")],...models.map(model=>[model,model])],filters.costModel ?? "")}
    ${select(t,"apiCost","costPrice",[["",t("all")],["priced",t("onlyPriced")],["missing",t("missingRate")],["not-reported",t("notReported")]],filters.costPrice ?? "")}
    ${select(t,"sort","costSort",[["time",t("time")],["cost",t("apiCost")]],filters.costSort ?? "time")}</div>`
    + (a.requestsTruncated ? `<p class="wb-hint">${escape(t("costCoverage"))}</p>` : "")
    + outputRows(rows.slice(page.from,page.from+6),["request","tokenDetail","total","apiCost","savings"],row => [
      `<strong class="wb-model-name" title="${escape(row.model ?? t("notReported"))}">${escape(row.model ?? t("notReported"))}</strong><small>${escape(f.time(row.at))} ${turnButton(t,row)}</small>`,
      `<span class="wb-token-columns">${["inputTokens","cachedInputTokens","outputTokens"].map(key=>tokenReading(row[key],f,t)).join(" / ")}</span>`,
      tokenReading(row.totalTokens,f,t), price(row.estimatedUsd,f,t,missingPrice(row),false),
      price(row.cacheSavingsUsd,f,t,missingPrice(row),false),
    ],t) + page.controls;
}

function requestLedger(a, filters, t, f) {
  const input = array(a.requests);
  const sources = [...new Set(input.map(row => row.source).filter(Boolean))];
  const accounts = [...new Set(input.map(row => row.accountId).filter(Boolean))];
  const options = {...filters,priceRange:"all"};
  const rows = requestSelection(input,options);
  const page = pagination(t,"handoffRequestPage",10,rows.length,filters.handoffRequestPage);
  return `<h3 class="wb-group">${escape(t("sessionRequests"))}</h3><div class="wb-filters">${select(t,"endpoint","source",[["all",t("all")],...sources.map(item=>[item,item])],options.source??"all")}
    ${select(t,"account","account",[["all",t("all")],["unassigned",t("unknown")],...accounts.map((item,index)=>[item,t("account")+" "+(index+1)])],options.account??"all")}
    ${select(t,"status","status",[["all",t("all")],["success",t("statusSuccess")],["error",t("statusError")]],options.status??"all")}
    ${select(t,"sort","sort",[["time",t("time")],["tokens",t("total")],["cost",t("apiCost")],["duration",t("duration")],["speed",t("throughput")]],options.sort??"time")}</div>`
    + outputRows(rows.slice(page.from,page.from+10),["request","status","total","apiCost"],row => [
      `<div class="wb-request-heading"><strong class="wb-model-name" title="${escape(row.model??t("notReported"))}">${escape(row.model??t("notReported"))}</strong><time>${escape(f.time(row.at))}</time></div>`,
      escape(row.status?categoryName(row.status,t):t("notReported")),
      tokenReading(row.totalTokens,f,t),price(row.estimatedUsd,f,t,missingPrice(row),false),
    ],t)
    + page.controls;
}

const isBadCommand = row => ["failed","error","timeout","cancelled","aborted"].includes(row.status) || (number(row.exitCode) && row.exitCode !== 0);
const isSuccessfulCommand = row => ["succeeded","success","complete","completed","ok"].includes(row.status) || row.exitCode === 0;
const isSlow = (row,threshold) => number(row.durationMs) && row.durationMs >= threshold;
const commandFilter = (row,mode,threshold) => mode === "failed" ? isBadCommand(row) : mode === "succeeded" ? isSuccessfulCommand(row) :
  mode === "background" ? row.background === true : mode === "slow" ? isSlow(row,threshold) : true;

function changes(d,a,t,f) {
  const history = array(d.trend);
  const rows = [...array(d.changes ?? a.changes)].sort(byRecent).slice(0,12);
  return activityList(rows,(row)=>{
    const kind = rolloutKey(row.kind);
    const compacted = kind === "compaction";
    const at = stamp(row.at);
    const compactionPoint = compacted && Number.isFinite(at) ? history.find(point=>point.compaction && stamp(point.at)>=at && stamp(point.at)-at<=600_000) : null;
    const exactPoint = Number.isFinite(at) ? history.find(point=>stamp(point.at)===at) : null;
    const exactEvent = Number.isFinite(at) ? array(d.trace).find(event=>stamp(event.at)===at
      && (compacted ? rolloutKey(event.label) === "context_compacted" : rolloutKey(event.label) === kind)) : null;
    const turn = turnOf(row) ?? turnOf(compactionPoint) ?? turnOf(exactPoint) ?? turnOf(exactEvent);
    const decrease = [row.deltaTokens,row.delta,compactionPoint?.deltaTokens].find(number);
    const reduced = number(decrease) && decrease<0 ? -decrease : row.amount;
    const remaining = compactionPoint?.contextTokens ?? exactPoint?.contextTokens;
    const label = compacted ? t("compactedNow") : categoryName(row.kind,t);
    const details = [
      kind === "model_change" && row.from && row.to ? row.from + " → " + row.to : "",
      number(reduced) && (compacted || kind === "context_drop" || kind === "context_trim") ? sentence(t,"decreaseTokens",{n:f.compact(reduced)}) : "",
      number(remaining) && compacted ? sentence(t,"remainingTokens",{n:f.compact(remaining)}) : "",
    ].filter(Boolean);
    return `<li class="wb-record" data-key="change-${escape(row.kind)}-${escape(row.at)}"><div class="wb-record-main"><strong>${escape([label,...details].join(" · "))}</strong></div>
      <div class="wb-record-meta">${row.at ? escape(f.time(row.at)) : ""}${turnButton(t,{turn})}${turn ? jumpButton(t,"trend","turn:"+turn,"jumpToTrend") : ""}</div></li>`;
  },t);
}

function files(d,filters,t,f) {
  const rows = array(d.files);
  const kinds = [...new Set(rows.map(row => row.kind).filter(Boolean))];
  const labels = new Map();
  for (const row of rows) {
    const label = row.label ?? row.name;
    if (!labels.has(label)) labels.set(label,new Set());
    if (row.pathId) labels.get(label).add(row.pathId);
  }
  const selected = rows.filter(row => (!filters.fileKind || row.kind === filters.fileKind)
    && qmatch(filters.fileSearch,row.label,row.name,row.pathId,row.kind,row.tool)).sort((a,b)=>byRecent(a,b)||Number(turnOf(b))-Number(turnOf(a)));
  const page = pagination(t,"filePage",10,selected.length,filters.filePage);
  return `<div class="wb-filters">${select(t,"category","fileKind",[["",t("all")],...kinds.map(id => [id,categoryName(id,t)])],filters.fileKind ?? "")}${search(t,"searchFiles","fileSearch",filters.fileSearch)}</div>`
    + activityList(selected.slice(page.from,page.from+10),row=>{
      const label = row.label ?? row.name ?? t("notReported");
      const duplicate = labels.get(label)?.size>1 ? ` <small>#${escape(row.pathId?.slice(0,8) ?? "")}</small>` : "";
      return `<li class="wb-record" data-key="file-${escape(row.pathId ?? label)}-${escape(row.kind)}-${escape(turnOf(row))}">
        <div class="wb-record-main"><strong>${escape(label)}</strong>${duplicate}</div><div class="wb-record-meta">${escape(categoryName(row.kind,t))}${row.at ? " · "+escape(f.time(row.at)) : ""}${turnButton(t,row)}</div></li>`;
    },t) + page.controls;
}

function commands(d,filters,t,f) {
  const thresholds = [1000,2000,5000,10000,30000];
  const threshold = thresholds.includes(Number(filters.commandSlow)) ? Number(filters.commandSlow) : 2000;
  const mode = filters.commandStatus ?? "";
  const rank = row => isBadCommand(row) ? 2 : isSlow(row,threshold) ? 1 : 0;
  const shown = array(d.commands).filter(row => commandFilter(row,mode,threshold) && qmatch(filters.commandSearch,row.name,row.label,row.status,turnOf(row)))
    .sort((a,b)=>rank(b)-rank(a)||byRecent(a,b)||Number(turnOf(b))-Number(turnOf(a)));
  const page = pagination(t,"commandPage",10,shown.length,filters.commandPage);
  const statusLabel = isDefault => isDefault ? t("longCommand") : `${t("slowItem")} · ≥ ${f.ms(threshold)}`;
  return `<div class="wb-filters">${select(t,"commandStatus","commandStatus",[["",t("allCommands")],["failed",t("statusError")],["slow",statusLabel(threshold===2000)],["background",t("statusBackground")],["succeeded",t("statusSuccess")]],mode)}
    ${select(t,"slowAfter","commandSlow",thresholds.map(ms=>[ms,f.ms(ms)]),threshold)}
    ${search(t,"commandSearch","commandSearch",filters.commandSearch)}
    <button class="wb-inline" type="button" data-action="clear-commands"${mode || filters.commandSearch || threshold!==2000 ? "" : " disabled"}>${escape(t("clearFilters"))}</button></div>`
    + activityList(shown.slice(page.from,page.from+10),row=>{
      const bad = isBadCommand(row), slow = isSlow(row,threshold);
      const status = bad ? t("statusError") : isSuccessfulCommand(row) ? t("statusSuccess") : row.status && row.status!=="unknown" ? categoryName(row.status,t) : null;
      const start = row.startedAt ? t("startedAt")+" "+f.time(row.startedAt) : row.at ? f.time(row.at) : null;
      const meta = [start,number(row.durationMs) ? f.ms(row.durationMs) : null,number(row.exitCode) ? t("exitCode")+" "+f.num(row.exitCode) : null,
        row.background ? t("statusBackground") : null].filter(Boolean).map(escape).join(" · ");
      const key = row.callId ?? [row.label,turnOf(row),row.at].join("-");
      return `<li class="wb-record" data-key="command-${escape(key)}">
        <div class="wb-record-main"><strong>${escape(row.label ?? row.name ?? t("notReported"))}</strong>
        ${status ? `<span class="${bad ? "wb-status--bad" : "wb-tag"}">${escape(status)}</span>` : ""}
        ${slow ? `<span class="wb-status--slow">${escape(t("slowItem"))}</span>` : ""}</div>
        <div class="wb-record-meta">${meta}${turnButton(t,row)}</div></li>`;
    },t) + page.controls;
}

function agents(d,filters,t,f) {
  const rows = array(d.agents);
  const classify = row => ["succeeded","completed","detached"].includes(row.status) ? "finishedAgent" :
    ["running","spawned","pending","in-progress","in_progress"].includes(row.status) ? "statusRunning" : "needsAttention";
  const groups = ["statusRunning","finishedAgent","needsAttention"].map(group=>[group,rows.filter(row=>classify(row)===group).sort(byRecent)]);
  const page = pagination(t,"agentPage",12,rows.length,filters.agentPage);
  let cutoff = 0;
  const visible = groups.flatMap(([group,entries]) => {
    const start = cutoff;
    cutoff += entries.length;
    const slice = entries.slice(Math.max(0,page.from-start),Math.max(0,page.from+12-start));
    return slice.length ? [[group,slice]] : [];
  });
  return visible.length ? visible.map(([group,items])=>`<h3 class="wb-group">${escape(t(group))}</h3>`
    + activityList(items,row=>{
      const id = String(row.id ?? turnOf(row) ?? "");
      const label = row.label && row.label!=="agent" ? row.label : sentence(t,"shortAgent",{n:id.replace(/^agent-/,"").slice(-8).toUpperCase()||"?"});
      const meta = [row.at ? f.time(row.at) : "",row.relationship ? categoryName(row.relationship,t) : ""].filter(Boolean).map(escape).join(" · ");
      return `<li class="wb-record" data-key="agent-${escape(id)}"><div class="wb-record-main"><strong>${escape(label)}</strong>
        <span class="${group==="needsAttention" ? "wb-status--slow" : "wb-tag"}">${escape(categoryName(row.status ?? "notReported",t))}</span></div>
        <div class="wb-record-meta">${meta}${turnButton(t,row)}</div></li>`;
    },t)).join("")+page.controls : activityList([],()=>"",t);
}

function technical(d,a,t,f) {
  const tech = d.technical ?? {};
  const model = tech.model ?? a.model;
  const rows = [...array(d.attachments)].sort((a,b)=>byRecent(a,b)||Number(turnOf(b))-Number(turnOf(a))).slice(0,10);
  return (model ? definition(t,[["model",model]]) : "")
    + `<h3 class="wb-group">${escape(t("attachment"))}</h3>` + activityList(rows,row=>{
      const type = typeof row.mime==="string" && /^[a-z]+\/[a-z0-9.+-]+$/i.test(row.mime) ? row.mime.split("/").pop().toUpperCase() : categoryName(row.kind,t);
      const size = number(row.bytes) ? f.bytes(row.bytes) : t("notReported");
      return `<li class="wb-record"><div class="wb-record-main">${turnButton(t,row)}<strong>${escape(type)} · ${escape(size)}</strong></div></li>`;
    },t)
    + `<button class="wb-inline" data-action="connection" type="button">${escape(t("moreDiagnostics"))}</button>`;
}

export function renderCard(id,{snapshot,filters,t,f}) {
  const a = activityFor(snapshot), u = usageFor(snapshot), d = diagFor(snapshot);
  switch (id) {
    case "overview": return overview(snapshot,d,u,t,f);
    case "usage": return usage(a,d,t,f);
    case "efficiency": return efficiency(a,d,t,f);
    case "trend": return trend(d,a,filters,t,f);
    case "anatomy": return anatomy(d,filters,t,f);
    case "trace": return trace(d,filters,t,f);
    case "changes": return changes(d,a,t,f);
    case "files": return files(d,filters,t,f);
    case "commands": return commands(d,filters,t,f);
    case "agents": return agents(d,filters,t,f);
    case "technical": return technical(d,a,t,f);
    case "request-cost": return requestCost(a,filters,t,f);
    case "requests": return requestLedger(a,filters,t,f);
    default: return "";
  }
}

export function historyDrawer(snapshot,state,t,f) {
  const d = diagFor(snapshot);
  const a = activityFor(snapshot);
  const trend = array(d.trend).filter(row => turnOf(row) != null);
  const distinct = new Map(trend.map(row => [String(turnOf(row)),row]));
  for (const turn of array(d.turns)) {
    const key = String(turnOf(turn));
    distinct.set(key,{...distinct.get(key),...turn});
  }
  const rows = [...distinct.values()].sort((left,right) => (Number(turnOf(right)) || 0) - (Number(turnOf(left)) || 0));
  const page = pagination(t,"historyPage",8,rows.length,state.filters.historyPage);
  const selected = rows.find(row => String(turnOf(row)) === String(state.selectedTurn));
  const timing = selected && array(a.speedSamples).find(row => String(turnOf(row)) === String(turnOf(selected)));
  const detail = selected ? definition(t,[["turn",turnOf(selected)],["time",f.time(selected.at)],["consumed",f.num(selected.contextTokens)],
    ["input",f.num(selected.inputTokens)],["output",f.num(selected.outputTokens)],["duration",f.ms(selected.durationMs ?? selected.latencyMs ?? timing?.latencyMs)],
    ["ttft",f.ms(selected.timeToFirstTokenMs ?? timing?.timeToFirstTokenMs)],["throughput",f.rate(selected.tokensPerSecond ?? timing?.tokensPerSecond)]].filter(([,value])=>value!=="—"))
    + jumpButton(t,"trend","turn:"+turnOf(selected),"jumpToTrend") : "";
  return `<div class="wb-drawer-content">${detail}<div class="wb-toolbar wb-history-toolbar"><button type="button" data-action="latest">${escape(t("latest"))}</button></div>
    ${outputRows(rows.slice(page.from,page.from+8),["turn","time","consumed","output"],row => [
      `<button class="wb-inline" type="button" data-action="select-turn" aria-pressed="${String(state.selectedTurn) === String(turnOf(row))}" data-value="${escape(turnOf(row))}">${escape(turnOf(row))}</button>`,
      f.time(row.at),f.num(row.contextTokens),f.num(row.outputTokens),
    ],t)}${page.controls}</div>`;
}

export function eventDrawer(snapshot,key,t,f) {
  const d=diagFor(snapshot);
  const item=[...array(d.trace),...array(d.context?.entries)].find(row => itemKey(row) === String(key));
  if(!item) return `<p class="wb-empty">${escape(t("noRows"))}</p>`;
  return definition(t,[["event",eventLabel(item,t)],["category",categoryName(item.category,t)],["turn",turnOf(item)],["time",f.time(item.at)],
    ["bytes",f.bytes(item.bytes)],["estimated",f.num(item.estimatedTokens)],["duration",f.ms(item.durationMs)],["status",item.status && rolloutLabel(item.status,t)],
    ["exitCode",f.num(item.exitCode)]].filter(([,value])=>value!=null && value!=="—"));
}

