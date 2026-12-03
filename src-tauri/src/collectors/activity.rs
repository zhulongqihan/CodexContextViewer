use super::{fraction, is_current, unix_millis, valid_timestamp, SessionSnapshot};
use serde::Serialize;
use serde_json::{json, Value};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;

const MAX_REQUESTS: usize = 96;
const MAX_TURNS: usize = 128;
const MAX_CHANGES: usize = 32;
const MAX_SPEED_SAMPLES: usize = 24;
const MAX_ANALYTICS_SPEED: usize = 1_024;
const MAX_DAY_BUCKETS: usize = 4_096;
const LEDGER_ROWS: usize = 160;
const LEDGER_INFLIGHT: usize = 24;
const RECENT_TURN_SECS: u64 = 60 * 60;
const LONG_CONTEXT_THRESHOLD: u64 = 272_000;
const LONG_INPUT_MULTIPLIER: f64 = 2.0;
const LONG_OUTPUT_MULTIPLIER: f64 = 1.5;
pub(super) const PRICE_SOURCE: &str = "https://developers.openai.com/api/docs/pricing";
pub(super) const PRICE_VERSION: &str = "2026-12-01-standard";

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenAmounts {
    pub input_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub cache_write_input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}

impl TokenAmounts {
    pub(super) fn read(source: &Value) -> Self {
        Self {
            input_tokens: source["input_tokens"].as_u64(),
            cached_input_tokens: source["cached_input_tokens"].as_u64(),
            cache_write_input_tokens: source["cache_write_input_tokens"].as_u64(),
            output_tokens: source["output_tokens"].as_u64(),
            total_tokens: source["total_tokens"].as_u64(),
        }
    }

    fn add_reported(&mut self, next: &Self) {
        merge(&mut self.input_tokens, next.input_tokens);
        merge(&mut self.cached_input_tokens, next.cached_input_tokens);
        merge(
            &mut self.cache_write_input_tokens,
            next.cache_write_input_tokens,
        );
        merge(&mut self.output_tokens, next.output_tokens);
        merge(&mut self.total_tokens, next.total_tokens);
    }
}

fn merge(total: &mut Option<u64>, count: Option<u64>) {
    if let Some(count) = count {
        *total = Some(total.unwrap_or_default().saturating_add(count));
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub requests: u64,
    pub priced_requests: u64,
    pub unpriced_requests: u64,
    pub requests_missing_usage: u64,
    #[serde(skip)]
    pub missing_rate_requests: u64,
    pub estimated_usd: Option<f64>,
    pub cache_savings_usd: Option<f64>,
    #[serde(flatten)]
    pub tokens: TokenAmounts,
}

impl Totals {
    // The desktop ledger uses this extra breakdown while the CLI retains its existing JSON fields.
    pub fn viewer_json(&self) -> Value {
        let mut totals = serde_json::json!(self);
        totals["missingRateRequests"] = serde_json::json!(self.missing_rate_requests);
        totals
    }

    fn add(&mut self, other: &Self) {
        self.requests = self.requests.saturating_add(other.requests);
        self.priced_requests = self.priced_requests.saturating_add(other.priced_requests);
        self.unpriced_requests = self
            .unpriced_requests
            .saturating_add(other.unpriced_requests);
        self.requests_missing_usage = self
            .requests_missing_usage
            .saturating_add(other.requests_missing_usage);
        self.missing_rate_requests = self.missing_rate_requests.saturating_add(other.missing_rate_requests);
        self.tokens.add_reported(&other.tokens);
        if let Some(estimated) = other.estimated_usd {
            self.estimated_usd = Some(self.estimated_usd.unwrap_or_default() + estimated);
        }
        if let Some(savings) = other.cache_savings_usd {
            self.cache_savings_usd = Some(self.cache_savings_usd.unwrap_or_default() + savings);
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestRow {
    pub id: Option<String>,
    pub turn_id: Option<String>,
    pub at: Option<String>,
    pub source: &'static str,
    pub account: &'static str,
    pub account_id: Option<String>,
    pub model: Option<String>,
    pub status: &'static str,
    pub turn_status: &'static str,
    #[serde(flatten)]
    pub tokens: TokenAmounts,
    pub estimated_usd: Option<f64>,
    pub cache_savings_usd: Option<f64>,
    pub unpriced_reason: Option<&'static str>,
    pub latency_ms: Option<u64>,
    pub tokens_per_second: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRow {
    pub kind: &'static str,
    pub at: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub amount: Option<u64>,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speed {
    #[serde(skip)]
    turn_id: String,
    pub latency_ms: Option<u64>,
    pub time_to_first_token_ms: Option<u64>,
    pub tokens_per_second: Option<f64>,
    pub model: Option<String>,
    pub sampled_at: Option<String>,
    pub scope: &'static str,
    pub status: &'static str,
    pub basis: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inflight {
    pub id: String,
    pub started_at: Option<String>,
    pub model: Option<String>,
    pub source: &'static str,
    pub account_id: Option<String>,
    pub phase: &'static str,
    pub tokens_per_second: Option<f64>,
    pub first_token_at: Option<String>,
    pub timing_basis: Option<&'static str>,
}

#[derive(Clone, Debug, Default)]
struct Turn {
    model: Option<String>,
    status: Option<&'static str>,
    started_at: Option<String>,
    output_tokens: Option<u64>,
    reported_turn_output: Option<u64>,
    all_output_reported: bool,
    responses: u64,
    counter_baseline: Option<u64>,
    counter_output: Option<u64>,
    counter_at: Option<String>,
    counter_invalid: bool,
    finished: Option<TurnFinish>,
}

#[derive(Clone, Debug)]
struct TurnFinish {
    at: Option<String>,
    reported_duration: Option<u64>,
    ttft: Option<u64>,
    reported_rate: Option<f64>,
    reported_output: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pricing {
    pub source: &'static str,
    pub version: &'static str,
    pub currency: &'static str,
    pub estimated: bool,
    pub model: Option<String>,
    pub input_usd_per_million: Option<f64>,
    pub cached_input_usd_per_million: Option<f64>,
    pub output_usd_per_million: Option<f64>,
    pub long_context_threshold: Option<u64>,
    pub long_input_multiplier: Option<f64>,
    pub long_cached_input_multiplier: Option<f64>,
    pub long_output_multiplier: Option<f64>,
    pub subscription_paid_usd: Option<f64>,
}

impl Pricing {
    fn standard(model: Option<&str>) -> Self {
        let rates = model.and_then(rates);
        let long_context = rates.is_some_and(|rates| rates.extended_context);
        Self {
            source: PRICE_SOURCE,
            version: PRICE_VERSION,
            currency: "USD",
            estimated: true,
            model: model.map(str::to_owned),
            input_usd_per_million: rates.map(|rates| rates.input),
            cached_input_usd_per_million: rates.map(|rates| rates.cached),
            output_usd_per_million: rates.map(|rates| rates.output),
            long_context_threshold: long_context.then_some(LONG_CONTEXT_THRESHOLD),
            long_input_multiplier: long_context.then_some(LONG_INPUT_MULTIPLIER),
            long_cached_input_multiplier: long_context.then_some(LONG_INPUT_MULTIPLIER),
            long_output_multiplier: long_context.then_some(LONG_OUTPUT_MULTIPLIER),
            subscription_paid_usd: None,
        }
    }
}

#[derive(Clone, Copy)]
struct Rates {
    input: f64,
    cached: f64,
    output: f64,
    extended_context: bool,
}

fn rates(model: &str) -> Option<Rates> {
    let (input, cached, output, extended_context) = match model {
        "gpt-6.2-sol" => (2.0, 0.10, 10.0, true),
        "gpt-6.2-astra" => (8.0, 0.40, 40.0, true),
        "gpt-5.3-codex" | "gpt-5.2-codex" | "gpt-5.2" => (1.75, 0.175, 14.0, false),
        _ => return None,
    };
    Some(Rates {
        input,
        cached,
        output,
        extended_context,
    })
}

fn estimate(
    model: Option<&str>,
    tokens: &TokenAmounts,
    retention: &Value,
) -> Result<(f64, f64), &'static str> {
    let mut rates = model.and_then(rates).ok_or("model-price-unknown")?;
    let (Some(input), Some(cached), Some(output)) = (
        tokens.input_tokens,
        tokens.cached_input_tokens,
        tokens.output_tokens,
    ) else {
        return Err("usage-incomplete");
    };
    let write = tokens.cache_write_input_tokens.unwrap_or(0);
    let uncached = input
        .checked_sub(cached)
        .and_then(|total| total.checked_sub(write))
        .ok_or("usage-inconsistent")?;
    if rates.extended_context && input > LONG_CONTEXT_THRESHOLD {
        rates.input *= LONG_INPUT_MULTIPLIER;
        rates.cached *= LONG_INPUT_MULTIPLIER;
        rates.output *= LONG_OUTPUT_MULTIPLIER;
    }
    let write_rate = match (write, rates.extended_context, retention.as_str()) {
        (0, _, _) => 0.0,
        (_, true, Some("30m")) => rates.input * 1.25,
        (_, true, Some("12h")) => rates.input * 2.5,
        _ => return Err("cache-write-price-unknown"),
    };
    let estimate = (uncached as f64 * rates.input
        + cached as f64 * rates.cached
        + output as f64 * rates.output
        + write as f64 * write_rate)
        / 1_000_000.0;
    Ok((
        estimate,
        cached as f64 * (rates.input - rates.cached) / 1_000_000.0,
    ))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub source: &'static str,
    pub cwd: Option<String>,
    pub session_source: &'static str,
    pub account_scope: &'static str,
    pub account_id: Option<String>,
    pub model: Option<String>,
    pub model_provider: Option<String>,
    pub sampled_at: Option<String>,
    pub requests: Vec<RequestRow>,
    pub request_count: u64,
    pub requests_truncated: bool,
    pub totals: Totals,
    pub changes: Vec<ChangeRow>,
    pub speed: Option<Speed>,
    pub speed_samples: Vec<Speed>,
    pub inflight: Vec<Inflight>,
    pub pricing: Pricing,
    #[serde(skip)]
    model_totals: BTreeMap<Option<String>, Totals>,
    #[serde(skip)]
    day_totals: BTreeMap<(String, Option<String>), Totals>,
    #[serde(skip)]
    local_day_totals: BTreeMap<(String, Option<String>), Totals>,
    #[serde(skip)]
    undated_requests: u64,
    #[serde(skip)]
    truncated_day_totals: bool,
    #[serde(skip)]
    analytics_speed: Vec<Speed>,
    #[serde(skip)]
    analytics_speed_truncated: bool,
    #[serde(skip)]
    mode: Option<String>,
    #[serde(skip)]
    turns: BTreeMap<String, Turn>,
    #[serde(skip)]
    turn_order: VecDeque<String>,
    #[serde(skip)]
    thread_output_counter: Option<u64>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            source: "rollout",
            cwd: None,
            session_source: "unknown",
            account_scope: "unknown",
            account_id: None,
            model: None,
            model_provider: None,
            sampled_at: None,
            requests: Vec::new(),
            request_count: 0,
            requests_truncated: false,
            totals: Totals::default(),
            changes: Vec::new(),
            speed: None,
            speed_samples: Vec::new(),
            inflight: Vec::new(),
            pricing: Pricing::standard(None),
            model_totals: BTreeMap::new(),
            day_totals: BTreeMap::new(),
            local_day_totals: BTreeMap::new(),
            undated_requests: 0,
            truncated_day_totals: false,
            analytics_speed: Vec::new(),
            analytics_speed_truncated: false,
            mode: None,
            turns: BTreeMap::new(),
            turn_order: VecDeque::new(),
            thread_output_counter: None,
        }
    }
}

pub(super) fn source_timestamp(value: &Value) -> Option<&str> {
    value.as_str().filter(|stamp| valid_timestamp(stamp))
}

pub(super) fn identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| {
        !text.is_empty()
            && text.len() <= 128
            && text.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b':')
            })
    })
}

pub(super) fn compare_at(left: Option<&str>, right: Option<&str>) -> std::cmp::Ordering {
    match (left, right) {
        (Some(left), Some(right)) => left[..19]
            .cmp(&right[..19])
            .then_with(|| fraction(left).cmp(&fraction(right))),
        _ => left.cmp(&right),
    }
}

impl Activity {
    pub fn metadata(&mut self, row: &Value) {
        let metadata = &row["payload"];
        self.model_provider = identifier(&metadata["model_provider"]).map(str::to_owned);
        self.cwd = metadata["cwd"]
            .as_str()
            .filter(|cwd| {
                cwd.len() <= 1024
                    && !cwd.chars().any(char::is_control)
                    && Path::new(cwd).is_absolute()
            })
            .map(str::to_owned);
        self.session_source = match (metadata["originator"].as_str(), metadata["source"].as_str()) {
            (Some("Codex Desktop" | "codex-desktop"), _) => "desktop",
            (Some("codex_cli_rs" | "Codex CLI"), _) | (_, Some("cli")) => "cli",
            _ => "unknown",
        };
        if metadata["account_scoped"].as_bool() == Some(true) {
            if let Some(account) = identifier(&metadata["creator_account_id"]) {
                // Group rows without sending the account identifier to the frontend.
                let mut hash = DefaultHasher::new();
                account.hash(&mut hash);
                self.account_id = Some(format!("account-{:016x}", hash.finish()));
                self.account_scope = "account";
            }
        }
        self.observe(
            source_timestamp(&row["timestamp"])
                .or_else(|| source_timestamp(&metadata["timestamp"])),
        );
    }

    pub fn observe(&mut self, stamp: Option<&str>) {
        if stamp.is_some() && is_current(self.sampled_at.as_deref(), stamp) {
            self.sampled_at = stamp.map(str::to_owned);
        }
    }

    pub fn change(
        &mut self,
        kind: &'static str,
        stamp: Option<&str>,
        from: Option<String>,
        to: Option<String>,
        amount: Option<u64>,
    ) {
        if self.changes.len() >= MAX_CHANGES {
            self.changes.pop();
        }
        self.changes.insert(
            0,
            ChangeRow {
                kind,
                at: stamp.map(str::to_owned),
                from,
                to,
                amount,
                description: None,
            },
        );
    }

    fn turn(&mut self, id: &str) -> &mut Turn {
        if !self.turns.contains_key(id) {
            if self.turn_order.len() == MAX_TURNS {
                if let Some(oldest) = self.turn_order.pop_front() {
                    self.turns.remove(&oldest);
                }
            }
            self.turn_order.push_back(id.to_owned());
        }
        self.turns.entry(id.to_owned()).or_default()
    }

    pub fn turn_context(&mut self, payload: &Value, stamp: Option<&str>) {
        if let Some(provider) = identifier(&payload["model_provider"]) {
            self.model_provider = Some(provider.to_owned());
        }
        if let Some(model) = identifier(&payload["model"]) {
            if self.model.as_deref() != Some(model) {
                if self.model.is_some() {
                    self.change(
                        "model-changed",
                        stamp,
                        self.model.clone(),
                        Some(model.to_owned()),
                        None,
                    );
                }
                self.model = Some(model.to_owned());
                self.pricing = Pricing::standard(Some(model));
            }
            if let Some(id) = identifier(&payload["turn_id"]) {
                self.turn(id).model = Some(model.to_owned());
                if let Some(active) = self.inflight.iter_mut().find(|turn| turn.id == id) {
                    active.model = Some(model.to_owned());
                }
            }
        }
        let mode = identifier(&payload["collaboration_mode"]["mode"])
            .or_else(|| identifier(&payload["effort"]));
        if let Some(mode) = mode.filter(|mode| self.mode.as_deref() != Some(*mode)) {
            if self.mode.is_some() {
                self.change(
                    "mode-changed",
                    stamp,
                    self.mode.clone(),
                    Some(mode.to_owned()),
                    None,
                );
            }
            self.mode = Some(mode.to_owned());
        }
    }

    pub fn started(&mut self, payload: &Value, stamp: Option<&str>) {
        let Some(id) = identifier(&payload["turn_id"]) else {
            return;
        };
        let stamp = source_timestamp(&payload["started_at"])
            .or(stamp)
            .map(str::to_owned);
        if self.turns.get(id).is_some_and(|turn| turn.status.is_some()) {
            return;
        }
        let overlapping_turn = !self.inflight.is_empty();
        if overlapping_turn {
            for active in &self.inflight {
                if let Some(turn) = self.turns.get_mut(&active.id) {
                    turn.counter_invalid = true;
                }
            }
        }
        let counter_baseline = self.thread_output_counter;
        let turn = self.turn(id);
        turn.status = Some("running");
        turn.started_at = stamp.clone();
        turn.counter_baseline = counter_baseline;
        turn.counter_invalid = overlapping_turn;
        let model = turn.model.clone();
        if self.inflight.len() >= MAX_TURNS {
            self.inflight.remove(0);
        }
        self.inflight.push(Inflight {
            id: id.to_owned(),
            started_at: stamp,
            model,
            source: self.session_source,
            account_id: self.account_id.clone(),
            phase: "running",
            tokens_per_second: None,
            first_token_at: None,
            timing_basis: None,
        });
    }

    pub fn token_counter(&mut self, payload: &Value, stamp: Option<&str>) {
        let info = &payload["info"];
        let Some(total) = info["total_token_usage"]["output_tokens"].as_u64() else {
            return;
        };
        let previous = self.thread_output_counter.replace(total);
        let [active] = self.inflight.as_slice() else {
            return;
        };
        let Some(turn) = self.turns.get_mut(&active.id) else {
            return;
        };
        if stamp
            .zip(turn.started_at.as_deref())
            .is_none_or(|(at, start)| compare_at(Some(at), Some(start)).is_lt())
            || identifier(&payload["turn_id"]).is_some_and(|id| id != active.id)
            || previous.is_some_and(|count| count > total)
        {
            turn.counter_invalid = true;
            return;
        }
        let last = info["last_token_usage"]["output_tokens"].as_u64();
        if previous.is_none() && last == Some(total) {
            turn.counter_baseline = Some(0);
        }
        turn.counter_output = turn
            .counter_baseline
            .and_then(|baseline| total.checked_sub(baseline));
        turn.counter_at = stamp.map(str::to_owned);
    }

    pub fn finished(&mut self, payload: &Value, stamp: Option<&str>, status: &'static str) {
        let Some(id) = identifier(&payload["turn_id"]) else {
            return;
        };
        let turn = self.turn(id);
        if turn.status.is_some_and(|status| status != "running") {
            return;
        }
        turn.status = Some(status);
        turn.finished = Some(TurnFinish {
            at: source_timestamp(&payload["completed_at"])
                .or(stamp)
                .map(str::to_owned),
            reported_duration: payload["duration_ms"]
                .as_u64()
                .filter(|duration| *duration > 0),
            ttft: payload["time_to_first_token_ms"].as_u64(),
            reported_rate: payload["output_tokens_per_second"]
                .as_f64()
                .filter(|rate| rate.is_finite() && *rate >= 0.0),
            reported_output: payload["turn_token_usage"]["output_tokens"]
                .as_u64()
                .or_else(|| payload["output_tokens"].as_u64()),
        });
        self.inflight.retain(|turn| turn.id != id);
        self.publish_speed(id);
        for item in self
            .requests
            .iter_mut()
            .filter(|request| request.turn_id.as_deref() == Some(id))
        {
            item.turn_status = status;
        }
    }

    fn publish_speed(&mut self, id: &str) {
        let Some((turn, finish, status)) = self
            .turns
            .get(id)
            .and_then(|turn| Some((turn, turn.finished.as_ref()?, turn.status?)))
        else {
            return;
        };
        let duration = finish.reported_duration.or_else(|| {
            finish
                .at
                .as_deref()
                .zip(turn.started_at.as_deref())
                .and_then(|(end, start)| elapsed_millis(start, end))
        });
        let summed_output = turn.output_tokens.filter(|_| turn.all_output_reported);
        let counters_match = !turn.counter_invalid
            && finish
                .at
                .as_deref()
                .zip(turn.counter_at.as_deref())
                .is_some_and(|(end, count)| !compare_at(Some(count), Some(end)).is_gt());
        let output = finish
            .reported_output
            .or(turn.reported_turn_output.max(summed_output))
            .or_else(|| counters_match.then_some(turn.counter_output).flatten());
        let observed_rate = output
            .filter(|tokens| *tokens > 0)
            .zip(duration)
            .map(|(tokens, ms)| 1000.0 * tokens as f64 / ms as f64);
        let (rate, basis) = if status != "succeeded" {
            (None, "unavailable")
        } else if finish.reported_rate.is_some() {
            (finish.reported_rate, "reported-rate")
        } else if observed_rate.is_some() && finish.reported_duration.is_some() {
            (observed_rate, "logged-turn-duration")
        } else if observed_rate.is_some() {
            (observed_rate, "client-observed-turn")
        } else {
            (None, "unavailable")
        };
        if duration.is_some() || finish.ttft.is_some() || rate.is_some() {
            self.speed_samples.retain(|sample| sample.turn_id != id);
            let sample = Speed {
                turn_id: id.to_owned(),
                latency_ms: duration,
                time_to_first_token_ms: finish.ttft,
                tokens_per_second: rate,
                model: turn.model.clone(),
                sampled_at: finish.at.clone(),
                scope: "turn",
                status,
                basis,
            };
            self.analytics_speed.retain(|old| old.turn_id != id);
            self.analytics_speed.push(sample.clone());
            if self.analytics_speed.len() > MAX_ANALYTICS_SPEED {
                self.analytics_speed.sort_by(|left,right| compare_at(right.sampled_at.as_deref(), left.sampled_at.as_deref()));
                self.analytics_speed.truncate(MAX_ANALYTICS_SPEED);
                self.analytics_speed_truncated = true;
            }
            self.speed_samples.push(sample);
            self.speed_samples.sort_by(|left, right| {
                compare_at(right.sampled_at.as_deref(), left.sampled_at.as_deref())
            });
            self.speed_samples.truncate(MAX_SPEED_SAMPLES);
            self.speed = self
                .speed_samples
                .iter()
                .find(|sample| sample.tokens_per_second.is_some())
                .or_else(|| {
                    self.speed_samples
                        .iter()
                        .find(|sample| sample.status == "succeeded")
                })
                .cloned();
        }
    }

    pub(super) fn observed_request_progress(&mut self, payload: &Value, id: Option<&str>, stamp: Option<&str>) {
        let turn_id = identifier(&payload["turn_id"]);
        if id.is_none() || !matches!(payload["status"].as_str(), Some("running" | "in_progress")) { return; }
        let Some(active) = self.inflight.iter_mut().find(|turn| Some(turn.id.as_str()) == turn_id) else { return; };
        let Some((started,sampled)) = active.started_at.as_deref().zip(stamp) else {return;};
        if compare_at(Some(started), Some(sampled)).is_gt() {return;}
        if let Some(first) = source_timestamp(&payload["first_token_at"]).filter(|first| {
            !compare_at(Some(started),Some(first)).is_gt() && !compare_at(Some(first),Some(sampled)).is_gt()
        }) {
            active.first_token_at = Some(first.to_owned());
            active.phase = "streaming";
        }
        if let Some(rate) = payload["output_tokens_per_second"].as_f64().filter(|rate| rate.is_finite() && *rate >= 0.0) {
            active.tokens_per_second = Some(rate);
            active.phase = "streaming";
            active.timing_basis = Some("reported-active-request");
        }
    }

    pub fn request(&mut self, payload: &Value, id: Option<&str>, stamp: Option<&str>) {
        let tokens = TokenAmounts::read(&payload["usage"]);
        let turn_id = identifier(&payload["turn_id"]);
        let explicit_model = identifier(&payload["model"]).map(str::to_owned);
        let (turn_model, turn_status) = if let Some(turn_id) = turn_id {
            let turn = self.turn(turn_id);
            if let Some(reported) = payload["turn_token_usage"]["output_tokens"].as_u64() {
                turn.reported_turn_output =
                    Some(turn.reported_turn_output.unwrap_or_default().max(reported));
            }
            merge(&mut turn.output_tokens, tokens.output_tokens);
            turn.all_output_reported = id.is_some()
                && tokens.output_tokens.is_some()
                && (turn.responses == 0 || turn.all_output_reported);
            turn.responses += 1;
            let data = (turn.model.clone(), turn.status.unwrap_or("unknown"));
            if turn.finished.is_some() {
                self.publish_speed(turn_id);
            }
            data
        } else {
            (None, "unknown")
        };
        let model = explicit_model.or(turn_model);
        let prices = estimate(
            model.as_deref(),
            &tokens,
            &payload["prompt_cache_retention"],
        );
        let (estimated_usd, cache_savings_usd, unpriced_reason) = match prices {
            Ok((estimate, savings)) => (Some(estimate), Some(savings), None),
            Err(reason) => (None, None, Some(reason)),
        };
        let incomplete = [
            tokens.input_tokens,
            tokens.cached_input_tokens,
            tokens.output_tokens,
            tokens.total_tokens,
        ]
        .iter()
        .any(Option::is_none);
        let observed = Totals {
            requests: 1,
            priced_requests: u64::from(estimated_usd.is_some()),
            unpriced_requests: u64::from(estimated_usd.is_none()),
            requests_missing_usage: u64::from(incomplete),
            missing_rate_requests: u64::from(matches!(unpriced_reason, Some("model-price-unknown" | "cache-write-price-unknown"))),
            estimated_usd,
            cache_savings_usd,
            tokens: tokens.clone(),
        };
        self.totals.add(&observed);
        self.model_totals
            .entry(model.clone())
            .or_default()
            .add(&observed);
        if let Some(date) = stamp.and_then(|stamp| stamp.get(..10)) {
            let key = (date.to_owned(), model.clone());
            if let Some(total) = self.day_totals.get_mut(&key) { total.add(&observed); }
            else if self.day_totals.len() < MAX_DAY_BUCKETS { self.day_totals.insert(key, observed.clone()); }
            else { self.truncated_day_totals = true; }
        } else { self.undated_requests += 1; }
        if let Some(date) = stamp.and_then(local_date) {
            let key = (date, model.clone());
            if let Some(total) = self.local_day_totals.get_mut(&key) { total.add(&observed); }
            else if self.local_day_totals.len() < MAX_DAY_BUCKETS { self.local_day_totals.insert(key, observed); }
            else { self.truncated_day_totals = true; }
        }
        self.request_count = self.totals.requests;
        self.requests.push(RequestRow {
            id: id.map(str::to_owned),
            turn_id: turn_id.map(str::to_owned),
            at: stamp.map(str::to_owned),
            model,
            source: self.session_source,
            account: self.account_scope,
            account_id: self.account_id.clone(),
            turn_status,
            status: match payload["status"].as_str() {
                Some("succeeded" | "success" | "completed") => "succeeded",
                Some("failed" | "error") => "failed",
                Some("aborted" | "cancelled") => "aborted",
                Some("running" | "in_progress") => "running",
                _ => "observed",
            },
            tokens,
            estimated_usd,
            cache_savings_usd,
            unpriced_reason,
            latency_ms: payload["duration_ms"].as_u64(),
            tokens_per_second: payload["output_tokens_per_second"]
                .as_f64()
                .filter(|rate| rate.is_finite() && *rate >= 0.0),
        });
        self.requests
            .sort_by(|left, right| compare_at(right.at.as_deref(), left.at.as_deref()));
        if self.requests.len() > MAX_REQUESTS {
            self.requests.truncate(MAX_REQUESTS);
            self.requests_truncated = true;
        }
    }
}

pub(super) fn elapsed_millis(start: &str, end: &str) -> Option<u64> {
    fn instant(stamp: &str) -> Option<u64> {
        let seconds = unix_seconds(stamp)?;
        let fractional = fraction(stamp);
        let millis = fractional[..3]
            .iter()
            .fold(0_u64, |value, digit| value * 10 + u64::from(*digit - b'0'));
        seconds.checked_mul(1000)?.checked_add(millis)
    }
    instant(end)?
        .checked_sub(instant(start)?)
        .filter(|duration| *duration > 0)
}

pub(super) fn recent_preview(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    // Codex can store injected workspace context as a user-role response item.
    if [
        "# AGENTS",
        "<environment_context>",
        "<user_instructions>",
        "<INSTRUCTIONS>",
        "<RELEVANT_SKILLS>",
    ]
    .iter()
    .any(|prefix| line.starts_with(prefix))
    {
        return None;
    }
    if line.len() > 8_192 || line.starts_with(['<', '`']) || line.chars().any(|ch| {
        ch.is_control() && ch != '\t' || matches!(ch, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}')
    }) {
        return Some("…".into());
    }
    let lowercase = line.to_ascii_lowercase();
    if [
        "password",
        "api key",
        "api_key",
        "auth token",
        "authorization",
        "bearer ",
        "private key",
        "passphrase",
        "credential",
        "secret",
        "密码",
        "密碼",
        "密钥",
        "金鑰",
        "口令",
        "令牌",
    ]
    .iter()
    .any(|cue| lowercase.contains(cue))
    {
        return Some("…".into());
    }
    let end = line
        .char_indices()
        .find_map(|(index, ch)| {
            (matches!(ch, '。' | '！' | '？')
                || matches!(ch, '.' | '!' | '?')
                    && line[index + ch.len_utf8()..].starts_with(char::is_whitespace))
            .then_some(index + ch.len_utf8())
        })
        .unwrap_or(line.len());
    let sanitized = line[..end]
        .split_whitespace()
        .map(|word| {
            let digits = word.chars().filter(|ch| ch.is_numeric()).count();
            let ascii_identifier = word.len() >= 15
                && word
                    .bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || b"-_+=".contains(&ch));
            let has_identifier_prefix = [
                "sk-", "sk_", "ghp_", "gho_", "ghu_", "ghs_", "glpat-", "xox", "akia", "asia",
                "eyj",
            ]
            .iter()
            .any(|prefix| lowercase.contains(prefix) && word.to_ascii_lowercase().contains(prefix));
            let sensitive = word.contains(['@', '/', '\\', '=', '<', '>', '`'])
                || digits >= 7
                || ascii_identifier
                || has_identifier_prefix
                || word.match_indices('.').count() >= 2 && word.is_ascii();
            if sensitive {
                "…"
            } else {
                word
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    Some(sanitized.chars().take(20).collect())
}

struct RequestCursor<'a> {
    session: &'a str,
    rows: &'a [RequestRow],
}

impl Ord for RequestCursor<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        compare_at(self.rows[0].at.as_deref(), other.rows[0].at.as_deref())
            .then_with(|| self.session.cmp(other.session))
    }
}

impl PartialOrd for RequestCursor<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for RequestCursor<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for RequestCursor<'_> {}

pub(super) fn ledger_snapshot<'a>(
    sessions: impl Iterator<Item = (&'a str, &'a Activity)>,
    catalog_complete: bool,
) -> Value {
    let mut totals = Totals::default();
    let mut scopes = BTreeMap::<(_, _), Totals>::new();
    let mut model_totals = BTreeMap::<(_, _, _), Totals>::new();
    let mut accounts = BTreeMap::new();
    let mut heads = Vec::new();
    let mut running = Vec::new();
    let mut sampled_at = None;
    let mut indexed_sessions = 0;
    let now = unix_millis() / 1_000;
    for (session, activity) in sessions {
        indexed_sessions += 1;
        if compare_at(activity.sampled_at.as_deref(), sampled_at).is_gt() {
            sampled_at = activity.sampled_at.as_deref();
        }
        running.extend(activity.inflight.iter().filter(|item| {
            item.started_at
                .as_deref()
                .and_then(unix_seconds)
                .is_some_and(|start| start <= now && now - start < RECENT_TURN_SECS)
        }));
        let account = activity.account_id.as_deref();
        if let Some(id) = account {
            accounts
                .entry(id)
                .or_insert_with(|| id.get(8..16).unwrap_or(id));
        }
        if activity.requests.is_empty() {
            continue;
        }
        totals.add(&activity.totals);
        scopes
            .entry((account, activity.session_source))
            .or_default()
            .add(&activity.totals);
        for (model, totals) in &activity.model_totals {
            model_totals
                .entry((account, activity.session_source, model.as_deref()))
                .or_default()
                .add(totals);
        }
        heads.push(RequestCursor {
            session,
            rows: &activity.requests,
        });
    }
    let mut queue = BinaryHeap::from(heads);
    let mut rows = Vec::new();
    while rows.len() < LEDGER_ROWS {
        let Some(RequestCursor {
            session,
            rows: pending,
        }) = queue.pop()
        else {
            break;
        };
        rows.push(&pending[0]);
        if pending.len() > 1 {
            queue.push(RequestCursor {
                session,
                rows: &pending[1..],
            });
        }
    }
    let scopes = scopes.into_iter().map(|((account, source), totals)| {
        serde_json::json!({"accountId":account, "source":source, "totals":totals.viewer_json()})
    }).collect::<Vec<_>>();
    let models = model_totals.into_iter().map(|((account, source, model), totals)| {
        serde_json::json!({"accountId":account, "source":source, "model":model, "totals":totals.viewer_json()})
    }).collect::<Vec<_>>();
    let accounts = accounts
        .into_iter()
        .map(|(id, label)| serde_json::json!({"id":id, "label":label}))
        .collect::<Vec<_>>();
    let pricing = Pricing::standard(
        rows.iter()
            .filter_map(|row| row.model.as_deref())
            .find(|model| rates(model).is_some()),
    );
    running
        .sort_by(|left, right| compare_at(right.started_at.as_deref(), left.started_at.as_deref()));
    running.truncate(LEDGER_INFLIGHT);
    serde_json::json!({
        "source":"rollout", "requests":rows, "totals":totals.viewer_json(), "scopes":scopes, "accounts":accounts,
        "models":models, "pricing":pricing, "sampledAt":sampled_at, "inflight":running,
        "indexedSessions":indexed_sessions, "coverage": if catalog_complete { "complete" } else { "partial" },
        "requestsTruncated":totals.requests > rows.len() as u64,
    })
}

pub(super) fn dashboard_analytics<'a>(sessions: impl Iterator<Item = &'a SessionSnapshot>, catalog_complete: bool) -> Value {
    let mut days = BTreeMap::<&str, Totals>::new();
    let mut archive = Vec::new();
    let mut totals = Totals::default();
    for session in sessions {
        let data = &session.activity;
        for ((date, _), observed) in &data.day_totals {
            days.entry(date).or_default().add(observed);
        }
        totals.add(&data.totals);
        if data.sampled_at.is_some() {
            archive.push(session);
        }
    }
    archive.sort_by(|left, right| compare_at(right.activity.sampled_at.as_deref(), left.activity.sampled_at.as_deref())
        .then_with(|| left.thread_id.cmp(&right.thread_id)));
    let usage = |totals: &Totals| json!({
        "requests": totals.requests,
        "inputTokens": totals.tokens.input_tokens,
        "cachedInputTokens": totals.tokens.cached_input_tokens,
        "outputTokens": totals.tokens.output_tokens,
        "totalTokens": totals.tokens.total_tokens,
    });
    let days = days.into_iter().map(|(date, totals)| json!({"date":date, "totals":usage(&totals)})).collect::<Vec<_>>();
    let sessions = archive.into_iter().map(|session| {
        let data = &session.activity;
        json!({"project":session.project_label(), "sampledAt":data.sampled_at, "model":data.model,
            "source":data.session_source, "totals":{"totalTokens":data.totals.tokens.total_tokens}})
    }).collect::<Vec<_>>();
    json!({"source":"rollout", "coverage":if catalog_complete {"complete"} else {"partial"},
        "dateBasis":"utc-rollout", "days":days, "sessions":sessions, "totals":usage(&totals)})
}

pub(super) fn local_analytics<'a>(sessions: impl Iterator<Item = &'a SessionSnapshot>, catalog_complete: bool, local: bool) -> Value {
    const MAX_SPEED_ROWS: usize = 24_000;
    const MAX_ARCHIVE_ROWS: usize = 2_000;
    let mut totals = Totals::default();
    let mut days = BTreeMap::<(&str, Option<&str>, &str, Option<&str>), Totals>::new();
    let mut accounts = BTreeMap::<&str, &SessionSnapshot>::new();
    let mut account_windows = BTreeMap::new();
    let mut scoped_quotas = Vec::new();
    let mut archive = Vec::new();
    let mut speed = Vec::new();
    let mut tools = BTreeMap::<&str, u64>::new();
    let mut commands = BTreeMap::<&str, u64>::new();
    let mut skills = BTreeMap::<&str, u64>::new();
    let mut event_days = BTreeMap::<(&str, &str, &str, &str), u64>::new();
    let mut undated_requests = 0;
    let mut day_buckets_truncated = false;
    let mut speed_samples_truncated = false;
    for session in sessions {
        let data = &session.activity;
        let day_totals = if local { &data.local_day_totals } else { &data.day_totals };
        for ((date, model), observed) in day_totals {
            days.entry((date, model.as_deref(), data.session_source, data.account_id.as_deref())).or_default().add(observed);
        }
        totals.add(&data.totals);
        undated_requests += data.undated_requests;
        day_buckets_truncated |= data.truncated_day_totals;
        speed_samples_truncated |= data.analytics_speed_truncated;
        speed.extend(data.analytics_speed.iter().filter_map(|sample| {
            // Ranking compares successful turns with a known timestamp and model.
            (sample.status == "succeeded" && sample.sampled_at.is_some() && sample.model.is_some())
                .then_some((sample, data.session_source))
        }));
        for (counter, source) in [(&mut tools, &session.workbench.tools), (&mut commands, &session.workbench.command_counts), (&mut skills, &session.workbench.skills)] {
            for (label,count) in source { *counter.entry(label.as_str()).or_default() += count; }
        }
        if local {
            day_buckets_truncated |= session.workbench.day_counts_truncated;
            for ((date, kind, label), count) in &session.workbench.day_counts {
                let total = event_days.entry((date, kind, label, data.session_source)).or_default();
                *total = total.saturating_add(*count);
            }
        }
        if let Some(id) = data.account_id.as_deref() {
            let entry = accounts.entry(id).or_insert(session);
            if compare_at(session.quota_sampled_at.as_deref(),entry.quota_sampled_at.as_deref()).is_gt() { *entry = session; }
            if local {
                for window in &session.quota {
                    let key = (id, window.pool.as_deref(), window.window_minutes);
                    let selected = account_windows.entry(key).or_insert(window);
                    if compare_at(window.sampled_at.as_deref(),selected.sampled_at.as_deref()).is_gt() { *selected = window; }
                }
            }
        } else if session.quota_sampled_at.is_some() { scoped_quotas.push(session); }
        if data.sampled_at.is_some() { archive.push(session); }
    }
    speed.sort_by(|(left,_),(right,_)|compare_at(right.sampled_at.as_deref(),left.sampled_at.as_deref()));
    speed_samples_truncated |= speed.len() > MAX_SPEED_ROWS;
    speed.truncate(MAX_SPEED_ROWS);
    let speed: Vec<_> = speed.into_iter().map(|(sample,source)|{
        let mut row = json!({"sampledAt":sample.sampled_at,"model":sample.model,"source":source,"basis":sample.basis,
            "latencyMs":sample.latency_ms,"timeToFirstTokenMs":sample.time_to_first_token_ms,"tokensPerSecond":sample.tokens_per_second,"scope":sample.scope,"status":sample.status});
        if local { row["localDate"] = json!(sample.sampled_at.as_deref().and_then(local_date)); }
        row
    }).collect();
    archive.sort_by(|left,right|compare_at(right.activity.sampled_at.as_deref(),left.activity.sampled_at.as_deref())
        .then_with(||left.thread_id.cmp(&right.thread_id)));
    let indexed_sessions = archive.len();
    let sampled_at = archive.first().and_then(|session| session.activity.sampled_at.as_deref());
    let archive:Vec<_>=archive.iter().take(MAX_ARCHIVE_ROWS).map(|session| {
        let data=&session.activity;
        let project=session.project_label();
        let mut row = json!({"threadId":session.thread_id,"project":project,"preview":session.recent_preview,"sampledAt":data.sampled_at,
            "model":data.model,"source":data.session_source,"accountId":data.account_id,"totals":data.totals});
        if local { row["localDate"] = json!(data.sampled_at.as_deref().and_then(local_date)); }
        row
    }).collect();
    let quota_row = |id: Option<&str>, session: &SessionSnapshot| {
        json!({"accountId":id,"threadId":id.is_none().then_some(&session.thread_id),"scope":if id.is_some(){"account"}else{"session"},
            "planType":session.quota_plan_type,"windows":session.quota,"sampledAt":session.quota_sampled_at,"source":"rollout-account-snapshot"})
    };
    let mut by_account = BTreeMap::<&str, Vec<_>>::new();
    for ((id, _, _), window) in account_windows { by_account.entry(id).or_default().push(window); }
    let mut quota_rows:Vec<_>=accounts.iter().map(|(&id,&session)|{
        let mut row = quota_row(Some(id),session);
        if let Some(windows) = by_account.remove(id) { row["windows"] = json!(windows); }
        row
    }).collect();
    scoped_quotas.sort_by(|a,b|compare_at(b.quota_sampled_at.as_deref(),a.quota_sampled_at.as_deref()));
    quota_rows.extend(scoped_quotas.into_iter().take(48).map(|session|quota_row(None,session)));
    let days:Vec<_>=days.into_iter().map(|((date,model,source,account),totals)|json!({"date":date,"model":model,"source":source,"accountId":account,"totals":totals})).collect();
    fn ranked(counters: BTreeMap<&str,u64>) -> Vec<Value> {
        let mut values:Vec<_>=counters.into_iter().collect();
        values.sort_by(|(name,a),(other,b)|b.cmp(a).then_with(||name.cmp(other)));
        values.into_iter().take(120).map(|(name,count)|json!({"name":name,"count":count})).collect()
    }
    let mut analytics = json!({"source":"rollout","coverage": if catalog_complete {"complete"} else {"partial"}, "sampledAt":sampled_at,
        "indexedSessions":indexed_sessions,"days":days,"dateBasis":if local {"windows-local"} else {"utc-rollout"},"totals":totals,"sessions":archive,"speed":speed,"tools":ranked(tools),"commands":ranked(commands),"skills":ranked(skills),
        "quotaAccounts":quota_rows,"undatedRequests":undated_requests,"dayBucketsTruncated":day_buckets_truncated,"speedTruncated":speed_samples_truncated,
        "archiveTruncated":indexed_sessions>MAX_ARCHIVE_ROWS});
    if local {
        analytics["eventDays"] = json!(event_days.into_iter().map(|((date, kind, name, source), count)|
            json!({"date":date,"kind":kind,"name":name,"source":source,"count":count})).collect::<Vec<_>>());
    }
    analytics
}

pub(super) fn local_date(stamp: &str) -> Option<String> {
    use windows_sys::Win32::{Foundation::SYSTEMTIME, System::Time::SystemTimeToTzSpecificLocalTimeEx};

    unix_seconds(stamp)?;
    let field = |from, to| stamp[from..to].parse::<u16>().ok();
    let utc = SYSTEMTIME {
        wYear: field(0, 4)?, wMonth: field(5, 7)?, wDay: field(8, 10)?, wDayOfWeek: 0,
        wHour: field(11, 13)?, wMinute: field(14, 16)?, wSecond: field(17, 19)?, wMilliseconds: 0,
    };
    let mut local = SYSTEMTIME::default();
    // The Windows timezone database supplies the correct offset on the date of the event.
    if unsafe { SystemTimeToTzSpecificLocalTimeEx(std::ptr::null(), &utc, &mut local) } == 0 { return None; }
    Some(format!("{:04}-{:02}-{:02}", local.wYear, local.wMonth, local.wDay))
}

pub(crate) fn unix_seconds(stamp: &str) -> Option<u64> {
    if !valid_timestamp(stamp) {
        return None;
    }
    let year = stamp[..4].parse::<u64>().ok()?;
    let month = stamp[5..7].parse::<usize>().ok()?;
    let day = stamp[8..10].parse::<u64>().ok()?;
    let hour = stamp[11..13].parse::<u64>().ok()?;
    let minute = stamp[14..16].parse::<u64>().ok()?;
    let second = stamp[17..19].parse::<u64>().ok()?;
    let leap = |year: u64| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let months = [
        31,
        if leap(year) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year < 1970
        || !(1..=12).contains(&month)
        || !(1..=months[month - 1]).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let leap_days_before = |year: u64| (year - 1) / 4 - (year - 1) / 100 + (year - 1) / 400;
    let days = 365 * (year - 1970) + leap_days_before(year) - leap_days_before(1970)
        + months[..month - 1].iter().sum::<u64>()
        + day
        - 1;
    Some(days * 86_400 + hour * 3_600 + minute * 60 + second)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewer_ledger_preserves_zero_and_distinguishes_missing_rates() {
        let mut total = Totals { estimated_usd: Some(0.0), ..Totals::default() };
        total.add(&Totals { unpriced_requests: 2, missing_rate_requests: 1, requests_missing_usage: 1, ..Totals::default() });
        let viewer = total.viewer_json();
        assert_eq!(viewer["estimatedUsd"], 0.0);
        assert_eq!(viewer["missingRateRequests"], 1);
        assert_eq!(viewer["requestsMissingUsage"], 1);
        assert!(serde_json::json!(total).get("missingRateRequests").is_none());
    }

    #[test]
    fn orb_progress_uses_explicit_same_turn_telemetry_only() {
        let mut activity = Activity::default();
        activity.started(&json!({"turn_id":"turn-live"}), Some("2026-12-01T12:00:00Z"));
        assert_eq!(activity.inflight[0].phase,"running");
        assert_eq!(activity.inflight[0].tokens_per_second,None);
        activity.observed_request_progress(&json!({"turn_id":"old-turn","status":"running","output_tokens_per_second":100}),Some("old"),Some("2026-12-01T12:00:02Z"));
        assert_eq!(activity.inflight[0].phase,"running");
        activity.observed_request_progress(&json!({"turn_id":"turn-live","status":"running","output_tokens_per_second":18.0,"first_token_at":"2026-12-01T12:00:01Z"}),Some("live"),Some("2026-12-01T12:00:02Z"));
        assert_eq!(activity.inflight[0].phase,"streaming");
        assert_eq!(activity.inflight[0].tokens_per_second,Some(18.0));
        assert_eq!(activity.inflight[0].timing_basis,Some("reported-active-request"));
        activity.finished(&json!({"turn_id":"turn-live"}),Some("2026-12-01T12:00:04Z"),"succeeded");
        assert!(activity.inflight.is_empty());
    }
    use serde_json::json;

    const START: &str = "2026-11-30T23:59:59.500Z";
    const END: &str = "2026-12-01T00:00:01.500Z";

    fn counter(total: u64, last: u64) -> Value {
        json!({"info":{"total_token_usage":{"output_tokens":total},"last_token_usage":{"output_tokens":last}}})
    }

    #[test]
    fn cadence_uses_observed_turn_timestamps_and_late_request_once() {
        let mut state = Activity::default();
        let turn = json!({"turn_id":"turn-1"});
        state.started(&turn, Some(START));
        state.finished(&turn, Some(END), "succeeded");
        assert_eq!(state.speed.as_ref().unwrap().tokens_per_second, None);
        state.request(&json!({"turn_id":"turn-1","usage":{"output_tokens":45},"turn_token_usage":{"output_tokens":120}}), Some("response-1"), Some(END));
        state.finished(&turn, Some(END), "succeeded");
        let speed = state.speed.unwrap();
        assert_eq!(speed.tokens_per_second, Some(60.0));
        assert_eq!(speed.latency_ms, Some(2_000));
        assert_eq!(speed.basis, "client-observed-turn");
        assert_eq!(state.speed_samples.len(), 1);
    }

    #[test]
    fn cadence_uses_legacy_counter_without_double_counting_or_crossing_turns() {
        let mut state = Activity::default();
        let first = json!({"turn_id":"turn-1"});
        let second = json!({"turn_id":"turn-2"});
        let third = json!({"turn_id":"turn-3"});
        state.token_counter(&counter(1_000, 600), Some("2026-11-30T23:59:59.400Z"));
        state.started(&first, Some(START));
        state.token_counter(&counter(1_120, 120), Some("2026-12-01T00:00:00.500Z"));
        state.token_counter(&counter(1_120, 120), Some("2026-12-01T00:00:00.600Z"));
        state.finished(&first, Some(END), "succeeded");
        assert_eq!(state.speed.as_ref().unwrap().tokens_per_second, Some(60.0));
        state.started(&second, Some("2026-12-01T00:00:02Z"));
        state.started(&third, Some("2026-12-01T00:00:03Z"));
        state.token_counter(&counter(1_135, 15), Some("2026-12-01T00:00:04Z"));
        state.finished(&third, Some("2026-12-01T00:00:05Z"), "succeeded");
        state.token_counter(&counter(1_200, 65), Some("2026-12-01T00:00:06Z"));
        state.finished(&second, Some("2026-12-01T00:00:07Z"), "succeeded");
        assert_eq!(state.speed_samples[0].tokens_per_second, None);
        assert_eq!(state.speed_samples[1].tokens_per_second, None);
        assert_eq!(state.speed.unwrap().tokens_per_second, Some(60.0));
    }

    #[test]
    fn cadence_rejects_bad_clock_and_withholds_failed_turns_from_summary() {
        let mut state = Activity::default();
        let first = json!({"turn_id":"turn-1","output_tokens":20});
        state.started(&first, Some(END));
        state.finished(&first, Some(START), "succeeded");
        assert!(state.speed.is_none());
        let reported = json!({"turn_id":"turn-2","output_tokens_per_second":13.0});
        state.finished(&reported, Some(END), "succeeded");
        assert_eq!(state.speed.as_ref().unwrap().basis, "reported-rate");
        let failure =
            json!({"turn_id":"turn-3","duration_ms":3_000,"output_tokens_per_second":600.0});
        state.finished(&failure, Some("2026-12-01T00:00:08Z"), "failed");
        assert_eq!(state.speed.as_ref().unwrap().tokens_per_second, Some(13.0));
        assert_eq!(state.speed_samples[0].tokens_per_second, None);
    }

    #[test]
    fn recent_preview_redacts_before_cropping_and_keeps_one_short_sentence() {
        assert_eq!(
            recent_preview("   \n请检查滚动表现。 然后继续讨论").as_deref(),
            Some("请检查滚动表现。")
        );
        assert_eq!(
            recent_preview("见 https://example.invalid/private 后再执行").as_deref(),
            Some("见 … 后再执行")
        );
        assert_eq!(
            recent_preview(r"核对 F:\Sensitive\data 结果").as_deref(),
            Some("核对 … 结果")
        );
        assert_eq!(
            recent_preview("部署 ghp_Examples42 不显示该值").as_deref(),
            Some("部署 … 不显示该值")
        );
        assert_eq!(
            recent_preview("密码 abcdefgh 隐去整句").as_deref(),
            Some("…")
        );
        assert_eq!(
            recent_preview("请核对这一段很长的中文句子验证二十字符后会被裁剪")
                .unwrap()
                .chars()
                .count(),
            20
        );
        assert_eq!(recent_preview(" \n"), None);
        assert_eq!(
            recent_preview("# AGENTS.md instructions for project\nOther context"),
            None
        );
        assert_eq!(
            recent_preview("<environment_context>\n  <cwd>work</cwd>"),
            None
        );
    }
}
