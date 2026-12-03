use super::*;

#[path = "../dev_paths.rs"]
mod dev_paths;

const A: &str = "12345678-1234-4234-8234-123456789001";
const B: &str = "12345678-1234-4234-8234-123456789002";
const C: &str = "12345678-1234-4234-8234-123456789003";

fn fixture_report(value: Value) {
    println!("{value}");
}

fn json_line(value: Value) -> String {
    format!("{value}\n")
}

fn metadata_line(id: &str) -> String {
    json_line(serde_json::json!({"type":"session_meta","payload":{"id":id}}))
}

fn token_line(time: &str, amount: u64) -> String {
    json_line(serde_json::json!({
        "type":"event_msg", "timestamp":time,
        "payload":{
            "type":"token_count",
            "info":{"last_token_usage":{"total_tokens":amount},"total_token_usage":{"total_tokens":2*amount},"model_context_window":16384},
            "rate_limits":{"primary":{"window_minutes":10080,"used_percent":32.0,"resets_at":1796190087}}
        }
    }))
}

fn message_line(text: &str) -> String {
    json_line(serde_json::json!({
        "type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer",
        "content":[{"type":"output_text","text":text}]}
    }))
}

struct Fixture(PathBuf, PathBuf);

impl Fixture {
    fn new(case: &str) -> Self {
        let base = dev_paths::development_runtime_root().unwrap().join("collectors");
        dev_paths::no_reparse(&base).unwrap();
        fs::create_dir_all(&base).unwrap();
        assert_eq!(platform::canonical_root(&base).unwrap(), base);
        let path = base.join(format!("fixture-{}-{}-{case}", std::process::id(), unix_millis()));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("sessions")).unwrap();
        fs::create_dir(path.join("archived_sessions")).unwrap();
        Self(path, base)
    }

    fn rollout(&self, folder: &str, id: &str) -> PathBuf {
        self.0
            .join(folder)
            .join(format!("rollout-2026-11-30T16-00-00-{id}.jsonl"))
    }

    fn write(&self, id: &str, body: &str) -> PathBuf {
        let path = self.rollout("sessions", id);
        fs::write(&path, body).unwrap();
        path
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let scoped = platform::canonical_root(&self.0).unwrap();
        assert_eq!(scoped, self.0);
        assert_eq!(scoped.parent(), Some(self.1.as_path()));
        fs::remove_dir_all(scoped).unwrap()
    }
}

fn append(path: &Path, data: &str) {
    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
    file.write_all(data.as_bytes()).unwrap();
    file.flush().unwrap();
}

fn wait_until(collector: &mut Collector, predicate: impl Fn(&Collector) -> bool) -> Duration {
    let started = Instant::now();
    loop {
        collector.refresh().unwrap();
        if predicate(collector) {
            return started.elapsed();
        }
        assert!(started.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[test]
fn m3_workbench_uses_verified_turn_scope_and_redacted_rollout_metadata() {
    use serde_json::json;
    const AT: &str = "2026-12-01T13:00:00Z";
    let fixture = Fixture::new("workbench");
    let event = |kind: &str, payload: Value| json_line(json!({"type":kind,"timestamp":AT,"payload":payload}));
    let rows = [
        event("session_meta",json!({"id":A,"originator":"Codex Desktop","cli_version":"0.163.0"})),
        event("event_msg",json!({"type":"task_started","turn_id":"turn-one"})),
        event("response_item",json!({"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>fixture injected</environment_context>"}]})),
        event("turn_context",json!({"turn_id":"turn-one","model":"gpt-6.2-sol","effort":"high","mode":"plan","skill":"fixture-plan"})),
        event("response_item",json!({"type":"message","role":"user","content":[{"type":"input_text","text":"fixture-private-paragraph"},{"type":"input_image","image_url":"data:image/png;base64,AAAA"}]})),
        event("response_item",json!({"type":"function_call","name":"exec_command","call_id":"call-one","arguments":json!({"cmd":r"rg sentinel F:\private\fixture.rs F:\private\auth.json"}).to_string()})),
        event("response_item",json!({"type":"function_call","name":"exec_command","call_id":"call-one","arguments":"[]"})),
        event("event_msg",json!({"type":"item_completed","turn_id":"turn-one","item":{"type":"command_execution","id":"call-one","command":"rg private-caption","exitCode":2,"durationMs":214,"background":true}})),
        event("event_msg",json!({"type":"item_completed","turn_id":"turn-one","item":{"type":"file_change","changes":[{"path":r"F:\private\patch.rs"}]}})),
        token_line(AT,4400),
        event("compacted",json!({"id":"compact-1"})),
        token_line("2026-12-01T13:01:00Z",1700),
        event("event_msg",json!({"type":"task_complete","turn_id":"turn-one","duration_ms":557,"time_to_first_token_ms":111})),
    ].concat();
    fixture.write(A,&rows);
    fixture.write(B,&event("session_meta",json!({"id":B,"source":{"subagent":{"thread_spawn":{"parent_thread_id":A,"agent_nickname":"Fixture Agent"}}}})));
    let mut collector=Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector,|c| c.active_coverage_complete());
    let workbench=collector.workbench_snapshot(A).unwrap();
    assert_eq!(workbench["counts"],json!({"user":1,"files":2,"tools":1,"commands":1,"changes":2,"agents":1,"attachments":1}));
    assert_eq!(workbench["commands"][0]["exitCode"],2);
    assert_eq!(workbench["commands"][0]["durationMs"],214);
    assert_eq!(workbench["commands"][0]["status"],"failed");
    let timed=workbench["trace"].as_array().unwrap().iter().find(|row|row["tool"]=="exec_command").unwrap();
    assert_eq!(timed["durationMs"],214);
    assert!(timed["callId"].as_str().is_some_and(|id|id.starts_with("call-")&&id!="call-one"));
    assert_eq!(workbench["commands"][0]["turn"],1);
    assert_eq!(workbench["agents"][0]["relationship"],"rollout-parent");
    assert_eq!(workbench["trend"][1]["deltaTokens"],-2700);
    assert_eq!(workbench["trend"][1]["compaction"],true);
    assert_eq!(workbench["technical"]["cliVersion"],"0.163.0");
    assert_eq!(workbench["technical"]["localAttachmentRead"],false);
    assert_eq!(workbench["technical"]["mode"],"plan");
    assert_eq!(workbench["turns"][0]["timeToFirstTokenMs"],111);
    assert_eq!(workbench["turns"].as_array().unwrap().len(),1);
    assert_eq!(workbench["attachments"][0]["bytes"],3);
    assert!(collector.workbench_snapshot(C).is_none());
    let serialized=workbench.to_string();
    for secret in ["private", "AAAA", "auth.json", B] { assert!(!serialized.contains(secret)); }
}

#[test]
fn m3_analytics_keeps_per_day_usage_beyond_the_recent_request_list() {
    use serde_json::json;
    let fixture = Fixture::new("workbench-analytics");
    let group = |id, originator, count| {
        let mut rows=json_line(json!({"type":"session_meta","timestamp":"2026-12-01T00:00:00Z","payload":{"id":id,"originator":originator,"account_scoped":true,"creator_account_id":"fixture-only"}}));
        for index in 0..count {
            let date=if index%2==0 {"2026-11-30T13:00:00Z"} else {"2026-12-01T13:00:00Z"};
            let row=json_line(json!({"type":"token_usage_record","timestamp":date,"payload":{"thread_id":id,"response_id":format!("fixture-{index}"),"model":"gpt-6.2-sol","usage":{"input_tokens":100,"cached_input_tokens":50,"output_tokens":10,"total_tokens":110}}}));
            rows.push_str(&row);
        }
        rows
    };
    fixture.write(A,&group(A,"Codex Desktop",220));
    fixture.write(B,&group(B,"codex_cli_rs",180));
    let mut collector=Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector,|c| c.active_coverage_complete());
    let analytics=collector.local_analytics();
    let bins=analytics["days"].as_array().unwrap();
    assert_eq!(bins.len(),4);
    assert_eq!(bins.iter().filter_map(|bin| bin["totals"]["requests"].as_u64()).sum::<u64>(),400);
    assert_eq!(bins.iter().filter_map(|bin| bin["totals"]["totalTokens"].as_u64()).sum::<u64>(),44_000);
    assert_eq!(bins.iter().filter(|bin|bin["date"]=="2026-11-30" && bin["source"]=="desktop").count(),1);
    assert_eq!(analytics["quotaAccounts"].as_array().unwrap().len(),1);
    assert_eq!(analytics["totals"]["requests"],400);
    assert_eq!(collector.ledger_snapshot()["requests"].as_array().unwrap().len(),160);
    assert!(!analytics.to_string().contains("fixture-only"));
}

#[test]
fn m2_activity_uses_request_and_turn_provenance() {
    let fixture = Fixture::new("m2-activity");
    let header = json_line(
        serde_json::json!({"type":"session_meta","timestamp":"2026-11-30T09:00:00Z","payload":{
            "id":A, "cwd":r"R:\ExampleProject", "originator":"Codex Desktop", "source":"vscode",
            "account_scoped":true, "creator_account_id":"synthetic-account"
        }}),
    );
    let turn = json_line(
        serde_json::json!({"type":"turn_context","timestamp":"2026-11-30T09:00:01Z","payload":{
            "turn_id":"turn-a", "model":"gpt-6.2-sol"
        }}),
    );
    let row = json_line(
        serde_json::json!({"type":"token_usage_record","timestamp":"2026-11-30T09:00:02Z","payload":{
            "thread_id":A,"turn_id":"turn-a","response_id":"response-a","usage":{
                "input_tokens":10000,"cached_input_tokens":5000,"output_tokens":2000,"total_tokens":12000,"cache_write_input_tokens":0
            }
        }}),
    );
    let unknown = json_line(
        serde_json::json!({"type":"token_usage_record","timestamp":"2026-11-30T09:00:03Z","payload":{
            "thread_id":A,"turn_id":"turn-b","response_id":"response-b","usage":{"input_tokens":100,"output_tokens":40}
        }}),
    );
    let completed = json_line(
        serde_json::json!({"type":"event_msg","timestamp":"2026-11-30T09:00:03Z","payload":{
            "type":"task_complete","turn_id":"turn-a","duration_ms":2000,"time_to_first_token_ms":300
        }}),
    );
    let compacted = json_line(
        serde_json::json!({"type":"compacted","timestamp":"2026-11-30T09:00:04Z","payload":{}}),
    );
    fixture.write(
        A,
        &(header + &turn + &row + &row + &unknown + &completed + &compacted),
    );
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |reader| reader.session(A).is_some());
    let snapshot = serde_json::to_value(collector.session(A).unwrap()).unwrap();
    let activity = &snapshot["activity"];
    assert_eq!(activity["sessionSource"], "desktop");
    assert_eq!(activity["cwd"], r"R:\ExampleProject");
    assert_eq!(activity["accountScope"], "account");
    assert_eq!(snapshot["requestCount"], 2);
    assert_eq!(activity["totals"]["requests"], 2);
    assert_eq!(activity["totals"]["pricedRequests"], 1);
    assert_eq!(activity["requests"][1]["turnStatus"], "succeeded");
    assert_eq!(activity["requests"][0]["id"], "response-b");
    assert!(activity["requests"][0]["estimatedUsd"].is_null());
    assert_eq!(activity["speed"]["timeToFirstTokenMs"], 300);
    assert_eq!(activity["speedSamples"][0], activity["speed"]);
    assert_eq!(activity["speedSamples"][0]["scope"], "turn");
    assert_eq!(activity["changes"][0]["kind"], "compacted");
    assert!(!snapshot.to_string().contains("synthetic-account"));
    assert_eq!(
        activity["requests"][1]["estimatedUsd"].as_f64(),
        Some(0.0305)
    );
    assert_eq!(
        activity["requests"][1]["cacheSavingsUsd"].as_f64(),
        Some(0.0095)
    );

    let second_header = json_line(serde_json::json!({"type":"session_meta","payload":{
        "id":B, "originator":"codex_cli_rs", "account_scoped":false, "creator_account_id":"ignored"
    }}));
    let request = json_line(
        serde_json::json!({"type":"token_usage_record","timestamp":"2026-11-30T09:01:00Z","payload":{
            "thread_id":B,"turn_id":"turn-a","response_id":"response-a","status":"failed","usage":{"total_tokens":60}
        }}),
    );
    let aborted = json_line(
        serde_json::json!({"type":"event_msg","timestamp":"2026-11-30T09:01:01Z","payload":{
            "type":"turn_aborted","turn_id":"turn-a"
        }}),
    );
    fixture.write(B, &(second_header + &request + &aborted));
    wait_until(&mut collector, |reader| reader.session(B).is_some());
    let other = &collector.session(B).unwrap().activity;
    assert_eq!(other.requests[0].source, "cli");
    assert_eq!(other.account_scope, "unknown");
    assert_eq!(other.request_count, 1, "request IDs must dedupe per thread");
    assert_eq!(other.requests[0].status, "failed");
    assert_eq!(other.requests[0].turn_status, "aborted");
    assert_eq!(collector.session(A).unwrap().activity.totals.requests, 2);
    let ledger = collector.ledger_snapshot();
    assert_eq!(ledger["indexedSessions"], 2);
    assert_eq!(ledger["totals"]["requests"], 3);
    assert_eq!(ledger["totals"]["totalTokens"], 12060);
    assert_eq!(ledger["requests"][0]["source"], "cli");
    assert!(ledger["requests"][0]["accountId"].is_null());
    let desktop_account = ledger["requests"][1]["accountId"].as_str().unwrap();
    assert!(desktop_account.starts_with("account-"));
    assert_eq!(ledger["requests"][2]["accountId"], desktop_account);
    assert!(ledger["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["id"] == desktop_account));
    assert_eq!(ledger["scopes"][0]["source"], "cli");
    assert_eq!(ledger["scopes"][0]["totals"]["requests"], 1);
    assert_eq!(ledger["scopes"][1]["source"], "desktop");
    assert_eq!(ledger["scopes"][1]["totals"]["requests"], 2);
    assert_eq!(ledger["models"].as_array().unwrap().len(), 3);
    assert_eq!(ledger["pricing"]["model"], "gpt-6.2-sol");
    assert_eq!(ledger["pricing"]["longContextThreshold"], 272000);
    assert_eq!(ledger["pricing"]["longCachedInputMultiplier"], 2.0);
    assert_eq!(ledger["sampledAt"], "2026-11-30T09:01:01Z");
    assert!(ledger["inflight"].as_array().unwrap().is_empty());
    assert!(!ledger.to_string().contains("synthetic-account"));
    fixture_report(serde_json::json!({
        "source":"viewer-owned-m2-activity-fixture", "scopeAndDedup":true, "verifiedPricing":true,
        "missingPricesExcluded":true, "requestAndTurnFailureScoped":true, "ledgerAccountAndSourceIsolated":true
    }));
}

#[test]
fn m2_quota_uses_actual_windows_and_withdraws_on_reset() {
    let fixture = Fixture::new("m2-quota");
    let first_reset = unix_seconds("2026-11-30T14:00:00Z").unwrap();
    let weekly_reset = unix_seconds("2026-12-05T14:00:00Z").unwrap();
    let header = json_line(serde_json::json!({"type":"session_meta","payload":{
        "id":A,"account_scoped":true,"creator_account_id":"synthetic-account"
    }}));
    let rate = |stamp: &str, reset: u64, percent: f64, secondary: Option<Value>| {
        json_line(serde_json::json!({
            "type":"event_msg","timestamp":stamp,"payload":{"type":"token_count","rate_limits":{
                "limit_id":"codex", "plan_type":"pro", "primary":{"window_minutes":300,"used_percent":percent,"resets_at":reset},
                "secondary":secondary
            }}
        }))
    };
    let week =
        serde_json::json!({"window_minutes":10080,"used_percent":15.0,"resets_at":weekly_reset});
    let path = fixture.write(
        A,
        &(header
            + &rate(
                "2026-11-30T09:00:00Z",
                first_reset,
                20.0,
                Some(week.clone()),
            )
            + &rate("2026-11-30T09:01:00Z", first_reset, 40.0, Some(week))),
    );
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |reader| reader.session(A).is_some());
    let initial = collector.session(A).unwrap();
    assert_eq!(initial.quota_plan_type.as_deref(), Some("pro"));
    assert_eq!(initial.quota[0].cycle, Some("short"));
    assert_eq!(initial.quota[1].cycle, Some("week"));
    assert_eq!(
        initial.quota[0].estimated_exhaustion_at,
        unix_seconds("2026-11-30T09:04:00Z")
    );
    assert!(initial.quota[0].projected_remaining_tokens.is_none());
    assert!(initial.quota[1].estimated_exhaustion_at.is_none());
    append(
        &path,
        &rate("2026-11-30T14:01:00Z", first_reset + 18000, 3.0, None),
    );
    wait_until(&mut collector, |reader| {
        reader
            .session(A)
            .is_some_and(|snapshot| snapshot.quota.len() == 1)
    });
    let next = &collector.session(A).unwrap().quota[0];
    assert_eq!(next.used_percent, Some(3.0));
    assert!(next.estimated_exhaustion_at.is_none());
    assert!(next.pace_delta_percent.is_some());
    let account_header = |id: &str, account: &str| {
        json_line(serde_json::json!({
            "type":"session_meta","payload":{"id":id,"account_scoped":true,"creator_account_id":account}
        }))
    };
    fixture.write(
        B,
        &(account_header(B, "synthetic-account")
            + &rate("2026-11-30T14:02:00Z", first_reset + 18000, 4.0, None)),
    );
    fixture.write(
        C,
        &(account_header(C, "different-account")
            + &rate("2026-11-30T14:03:00Z", first_reset + 18000, 88.0, None)),
    );
    wait_until(&mut collector, |reader| {
        reader.session(B).is_some() && reader.session(C).is_some()
    });
    assert_eq!(
        collector
            .latest_account_quota(collector.session(A).unwrap())
            .windows[0]
            .used_percent,
        Some(4.0)
    );
    assert_eq!(
        collector
            .latest_account_quota(collector.session(C).unwrap())
            .windows[0]
            .used_percent,
        Some(88.0)
    );
    append(&path, &rate("2026-11-30T14:06:00Z", first_reset + 18000, 72.0, None)
        .replace("\"codex\"", "\"local-pool\""));
    wait_until(&mut collector, |reader| reader.session(A).unwrap().quota.len() == 2);
    let shared = collector.latest_account_quota(collector.session(A).unwrap());
    let reading = |pool: &str| shared.windows.iter()
        .find(|row| row.pool.as_deref() == Some(pool)).and_then(|row| row.used_percent);
    assert_eq!(reading("codex"), Some(4.0), "another pool's update cannot hide a newer same-account Codex reading");
    assert_eq!(reading("local-pool"), Some(72.0), "retain the current chat's other pools");
    assert!(collector.latest_account_quota(collector.session(B).unwrap()).windows.iter()
        .all(|row| row.pool.as_deref() != Some("local-pool")), "do not borrow a different chat's local pools");
    let late_codex = rate("2026-11-30T14:04:00Z", first_reset + 18000, 12.0, None);
    let older_codex = rate("2026-11-30T14:03:00Z", first_reset + 18000, 7.0, None);
    let latest_local = rate("2026-11-30T14:07:00Z", first_reset + 18000, 73.0, None)
        .replace("\"codex\"", "\"local-pool\"");
    append(&path, &(late_codex + &older_codex + &latest_local));
    wait_until(&mut collector, |reader| reader.session(A).unwrap().quota_sampled_at.as_deref() == Some("2026-11-30T14:07:00Z"));
    assert_eq!(collector.latest_account_quota(collector.session(B).unwrap()).windows[0].used_percent,
        Some(12.0), "keep the newest sample of each quota pool, even when the file arrives out of order");
    fixture_report(serde_json::json!({
        "source":"viewer-owned-m2-quota-fixture", "actualPeriods":true, "missingWindowUnfilled":true,
        "sameCycleTrend":true, "forecastWithdrawnOnReset":true, "quotaTokensNotInferred":true,
        "sameAccountSnapshotShared":true, "differentAccountsIsolated":true
    }));
}

#[test]
fn live_check_correlates_only_the_matching_turn() {
    let fixture = Fixture::new("live-check");
    let start = r#"{"type":"event_msg","payload":{"type":"task_started"}}"#;
    let entry = |role, content_kind, text, stamp| {
        json_line(serde_json::json!({
            "type":"response_item", "timestamp":stamp,
            "payload":{"type":"message","role":role,"phase":"final_answer",
                "content":[{"type":content_kind,"text":text}]}
        }))
    };
    let user = |text| entry("user", "input_text", text, "2026-11-30T09:20:10Z");
    let reply = |stamp| entry("assistant", "output_text", LIVE_CHECK_REPLY, stamp);
    let body = metadata_line(A)
        + &reply("2026-11-30T09:20:01Z")
        + start
        + "\n"
        + &user(LIVE_CHECK_PROMPT)
        + start
        + "\n"
        + &user("unrelated")
        + &reply("2026-11-30T09:20:02Z");
    let path = fixture.write(A, &body);
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |reader| reader.session(A).is_some());
    assert!(
        !collector
            .session(A)
            .unwrap()
            .assistant_completion
            .live_check_reply
    );

    append(
        &path,
        &(start.to_owned() + "\n" + &user(LIVE_CHECK_PROMPT) + &reply("2026-11-30T09:20:11Z")),
    );
    wait_until(&mut collector, |reader| {
        reader
            .session(A)
            .is_some_and(|snapshot| snapshot.assistant_completion.count == 3)
    });
    let completion = &collector.session(A).unwrap().assistant_completion;
    assert!(completion.live_check_reply);
    assert_eq!(
        completion.source_at.as_deref(),
        Some("2026-11-30T09:20:11Z")
    );
    assert!(completion.observed_unix_ms > 0);
}

#[test]
fn oversized_fingerprint_does_not_hide_verified_usage() {
    let fixture = Fixture::new("fingerprint-message-limit");
    let oversized = message_line(&"x".repeat(MAX_FINGERPRINT_MESSAGE_UNITS + 1));
    fixture.write(
        A,
        &(metadata_line(A) + &oversized + &token_line("2026-11-30T09:20:10Z", 42)),
    );
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |reader| reader.session(A).is_some());
    assert!(!collector.coverage_complete());
    assert!(collector.take_messages(A).is_empty());
    assert_eq!(collector.session(A).unwrap().context_tokens, Some(42));
    fixture_report(serde_json::json!({
        "source": "viewer-owned-fingerprint-message-limit-fixture",
        "oversizedMessageDisablesAutomaticBinding": true,
        "verifiedUsageRetained": true
    }));
}

#[test]
fn native_watch_and_rollout_replay() {
    let fixture = Fixture::new("native-watch");
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    assert_eq!(collector.diagnostics().watched_roots, 2);
    assert!(collector.coverage_complete());
    let path = fixture.write(A, &metadata_line(A));
    let discover = wait_until(&mut collector, |reader| reader.session(A).is_some());
    assert!(collector.diagnostics().native_notifications > 0);
    let latest = token_line("2026-11-30T09:20:10.400000Z", 42);
    append(&path, latest.trim_end_matches('\n'));
    wait_until(&mut collector, |reader| !reader.coverage_complete());
    assert_eq!(collector.session(A).unwrap().context_tokens, None);
    append(&path, "\n");
    let report_delay = wait_until(&mut collector, |reader| {
        reader
            .session(A)
            .is_some_and(|snapshot| snapshot.context_tokens == Some(42))
    });
    assert!(collector.coverage_complete());

    let late = token_line("2026-11-30T09:20:10Z", 900);
    let request = json_line(
        serde_json::json!({"type":"token_usage_record","payload":{"thread_id":A,"request_id":"one","turn_id":"turn-a"}}),
    );
    let unrelated = json_line(
        serde_json::json!({"type":"token_usage_record","payload":{"thread_id":B,"request_id":"wrong","turn_id":"turn-b"}}),
    );
    let compaction = json_line(
        serde_json::json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"contextCompaction","id":"compact-one"}}}),
    );
    append(
        &path,
        &format!("{late}{request}{request}{unrelated}{compaction}{compaction}\n{{invalid}}\n"),
    );
    wait_until(&mut collector, |reader| {
        reader
            .session(A)
            .is_some_and(|snapshot| snapshot.compaction_records == 1)
    });
    let result = collector.session(A).unwrap();
    assert_eq!(result.context_tokens, Some(42));
    assert_eq!(result.request_count, 1);
    assert!(!collector.coverage_complete());
    assert!(collector.session(B).is_none());

    fs::write(
        &path,
        format!(
            "{}{}",
            metadata_line(A),
            token_line("2026-11-30T09:20:30Z", 25)
        ),
    )
    .unwrap();
    wait_until(&mut collector, |reader| {
        reader.coverage_complete() && reader.session(A).unwrap().context_tokens == Some(25)
    });
    assert_eq!(collector.session(A).unwrap().request_count, 0);
    assert_eq!(collector.session(A).unwrap().compaction_records, 0);

    let archived = fixture.rollout("archived_sessions", A);
    fs::rename(&path, &archived).unwrap();
    wait_until(&mut collector, |reader| {
        reader.coverage_complete() && reader.tails[A].path == archived
    });
    assert_eq!(collector.session(A).unwrap().context_tokens, Some(25));

    fs::copy(&archived, &path).unwrap();
    wait_until(&mut collector, |reader| {
        reader.diagnostics().ambiguous_ids == 1
    });
    assert!(collector.session(A).is_none());
    assert!(!collector.coverage_complete());

    fs::remove_file(&path).unwrap();
    // Simulate losing all native wakeups. The scheduled scan must repair the catalog
    // without a watcher completion. A later refresh will reacquire watched roots.
    collector.watches.clear();
    collector.last_scan = Some(Instant::now() - RECONCILE_INTERVAL);
    collector.refresh().unwrap();
    assert!(collector.coverage_complete());
    assert_eq!(collector.session(A).unwrap().context_tokens, Some(25));
    let diagnostics = collector.diagnostics();
    drop(collector);
    drop(fixture);
    fixture_report(serde_json::json!({
        "source":"viewer-owned-rollout-fixture",
        "discoveryMs": discover.as_millis(),
        "completedLineToSnapshotMs": report_delay.as_millis(),
        "halfLineHeld": true, "duplicatesSuppressed": true,
        "outOfOrderSnapshotRejected": true, "foreignThreadRejected": true,
        "malformedLineReportedByCoverage": true, "truncationRecovered": true,
        "archiveRenameRecovered": true, "collisionClosesBinding": true,
        "missedWakeupReconciled": true, "fixtureReleased": true,
        "diagnostics":diagnostics
    }));
}

#[test]
fn strict_scope_and_proven_identity() {
    let fixture = Fixture::new("scope");
    fixture.write(A, &metadata_line(B));
    fixture.write(B, &metadata_line(B));
    // A valid filename and content outside the permitted rollout roots is ignored.
    fs::create_dir(fixture.0.join("unrelated")).unwrap();
    fs::write(fixture.rollout("unrelated", C), metadata_line(C)).unwrap();
    fixture.write(C, "{other scope is not parsed}");
    let mut collector =
        Collector::with_allowed_ids(fixture.0.clone(), &[A.to_owned(), B.to_owned()]).unwrap();
    collector.refresh().unwrap();
    assert!(collector.session(A).is_none());
    assert!(collector.session(B).is_some());
    assert!(collector.session(C).is_none());
    assert!(!collector.coverage_complete());
    assert!(parse_reference("codex://threads/../../unsafe").is_none());
    assert!(
        parse_reference("codex://threads/12345678-1234-4234-8234-123456789001?other=1").is_none()
    );

    fs::remove_file(fixture.rollout("sessions", A)).unwrap();
    let linked = fixture.0.join("sessions").join("2026");
    let other = fixture.0.join("unrelated");
    fs::write(fixture.rollout("unrelated", A), metadata_line(A)).unwrap();
    let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let status = std::process::Command::new(powershell)
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(format!(
            "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path '{}' -Target '{}' | Out-Null",
            linked.display(), other.display()
        ))
        .status().unwrap();
    assert!(status.success());
    assert!(platform::plain_path(&linked).is_err());
    collector.last_scan = Some(Instant::now() - RECONCILE_INTERVAL);
    collector.refresh().unwrap();
    assert!(collector.session(A).is_none());
    assert!(collector.session(B).is_some());
    assert!(!collector.coverage_complete());
    fs::remove_dir(&linked).unwrap();
    assert!(other.is_dir());
    drop(collector);
    drop(fixture);
    fixture_report(serde_json::json!({
        "source":"viewer-owned-boundary-fixture",
        "identityMismatchRejected":true,"irrelevantDirectoryExcluded":true,
        "explicitReferencesBounded":true,"invalidDeepLinksRejected":true,
        "realReparseFixtureExercised":true,
    }));
}

#[test]
fn line_larger_than_pass_does_not_block_following_records() {
    let fixture = Fixture::new("large-line");
    let mut text = metadata_line(A);
    text.extend(std::iter::repeat_n('x', PASS_BUDGET as usize + 10));
    text.push('\n');
    text.push_str(&token_line("2026-11-30T09:20:30Z", 75));
    fixture.write(A, &text);
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    assert_eq!(collector.session(A).unwrap().context_tokens, None);
    collector.last_scan = Some(Instant::now() - RECONCILE_INTERVAL);
    collector.refresh().unwrap();
    assert_eq!(collector.session(A).unwrap().context_tokens, Some(75));
    assert!(!collector.coverage_complete());
    fixture_report(serde_json::json!({
        "source":"viewer-owned-large-line-fixture","boundedSkipRecoveredFollowingRecord":true,
        "corruptLineDisablesCoverage":true
    }));
}

#[test]
fn live_recent_pool_ignores_incomplete_history_and_prioritizes_newest() {
    let fixture = Fixture::new("recent-pool");
    let archived = fixture.write(C, &(metadata_line(C) + &message_line("Verifiable history survives its unrelated bad line.") + "{invalid}\n"));
    let file = File::options().write(true).open(archived).unwrap();
    file.set_times(fs::FileTimes::new().set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1000))).unwrap();
    for number in 100..150 {
        let id = format!("12345678-1234-4234-8234-123456789{number}");
        fixture.write(&id, &(metadata_line(&id) + &message_line("Distinct recent fixture candidate content.")));
    }
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    assert!(collector.session(C).is_none());
    wait_until(&mut collector, |reader| reader.active_coverage_complete() && reader.session(C).is_some());
    assert!(!collector.coverage_complete());
    assert!(!collector.live_can_bind(C));
    assert_eq!(collector.live_fingerprint_catalog().iter().filter(|(_, _, active)| *active).count(),50);
    assert_eq!(collector.session(C).unwrap().messages.len(),1);
}

#[test]
fn live_fingerprints_include_the_first_reply_and_the_middle_of_long_replies() {
    use serde_json::json;
    let fixture = Fixture::new("visible-long-replies");
    let user = |text: &str| json_line(json!({"type":"response_item","payload":{
        "type":"message","role":"user","content":[{"type":"input_text","text":text}]}}));
    let prompt = "A synthetic introductory requirement. ".repeat(230);
    let reply = "第一次回复里，这句可见的说明应该能让查看器认出聊天。";
    let middle = "这是长回复中间一段独有的说明，前后都是不同的段落。";
    let long = format!("{}\n{middle}\n{}", "一份合成报告的前半段。\n".repeat(580), "一份合成报告的后半段。\n".repeat(580));
    fixture.write(A, &(metadata_line(A) + &user(&prompt) + &message_line(reply) + &user("Second synthetic question") + &message_line(&long)));
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |c| c.active_coverage_complete());
    let messages = &collector.session(A).unwrap().messages;
    assert!(messages.iter().any(|m| m.text == reply), "a long opening prompt must leave room for its answer");
    assert!(messages.iter().any(|m| m.text.contains(middle)), "the middle of a long reply should provide an independent observation");
    assert!(messages.iter().filter(|m| m.turn == 2 && m.role == "assistant").all(|m| long.contains(&m.text)), "each excerpt must be contiguous in its source");
    assert!(messages.iter().map(|m| m.text.len()).sum::<usize>() <= LIVE_WINDOW_BYTES);
}

#[test]
fn live_fingerprints_cover_visible_progress_before_the_final_answer() {
    use serde_json::json;
    let fixture = Fixture::new("visible-progress");
    let line = |phase: &str, text: &str| json_line(json!({"type":"response_item","payload":{
        "type":"message","role":"assistant","phase":phase,"content":[{"type":"output_text","text":text}]}}));
    let progress = "I finished the first synthetic check and am comparing its measurements against the second.";
    let hidden = "Hidden synthetic detail must never provide visible evidence.";
    fixture.write(A, &(metadata_line(A) + &line("commentary",progress) + &line("analysis",hidden)));
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |c| c.active_coverage_complete());
    let session = collector.session(A).unwrap();
    assert!(session.messages.iter().any(|m| m.text == progress));
    assert!(session.messages.iter().all(|m| !m.text.contains(hidden)));
    assert_eq!(session.assistant_completion.count, 0);
}

#[test]
fn candidate_reads_older_visible_body_only_from_the_verified_ready_file() {
    let fixture = Fixture::new("candidate-body");
    let user = |text: &str| json_line(serde_json::json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}}));
    let line = |phase: &str, text: &str| json_line(serde_json::json!({"type":"response_item","payload":{"type":"message","role":"assistant","phase":phase,"content":[{"type":"output_text","text":text}]}}));
    let marker = "Distinct passage outside a standard excerpt.";
    let long = "a".repeat(8000) + marker + &"b".repeat(28_000);
    let mut body = metadata_line(A) + &user("Synthetic opening request") + &line("final_answer","Synthetic opening answer")
        + &user("An older question") + &line("final_answer",&long);
    for _ in 0..12 { body += &user("Another synthetic request"); }
    body += &line("analysis","Hidden reasoning marker");
    body += &json_line(serde_json::json!({"type":"response_item","payload":{"type":"function_call_output","output":"Hidden tool marker"}}));
    let path = fixture.write(A, &body);
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |c| c.active_coverage_complete());
    assert!(!collector.session(A).unwrap().messages.iter().any(|m| m.text.contains(marker)));
    let epoch = collector.session(A).unwrap().fingerprint_epoch;
    assert!(collector.candidate_current(A,epoch));
    assert!(!collector.candidate_current(A,epoch + 1));
    let messages = collector.candidate_messages(A);
    assert!(messages.iter().any(|m| m.text.contains(marker)));
    assert!(messages.iter().any(|m| m.text == "An older question"));
    assert!(messages.windows(2).all(|pair| pair[0].turn <= pair[1].turn));
    assert!(messages.iter().all(|m| !m.text.contains("Hidden")));
    assert!(collector.candidate_messages(B).is_empty());
    append(&path, &line("commentary","Synthetic reply still arriving"));
    assert!(collector.candidate_current(A,epoch));
    assert!(collector.candidate_messages(A).iter().any(|m| m.text.contains(marker)));
    fs::write(&path, body.replace("Distinct passage", "Modified passage") + &line("commentary","Synthetic append")).unwrap();
    assert!(!collector.candidate_current(A,epoch));
    assert!(collector.candidate_messages(A).is_empty());
    let old_stamp = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, body.replace("Distinct passage", "Modified passage")).unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_modified(old_stamp).unwrap();
    assert!(!collector.candidate_current(A,epoch));
    assert!(collector.candidate_messages(A).is_empty());
    let other = fixture.0.join("synthetic-replacement");
    fs::write(&other, body.replace(A,B)).unwrap();
    fs::File::options().write(true).open(&other).unwrap().set_modified(old_stamp).unwrap();
    fs::rename(other,&path).unwrap();
    assert!(collector.candidate_messages(A).is_empty());
    assert!(!collector.candidate_current(A,epoch));
    fs::write(fixture.rollout("archived_sessions",A), &body).unwrap();
    collector.rescan_next_refresh();
    collector.refresh().unwrap();
    assert_eq!(collector.diagnostics().ambiguous_ids, 1);
    assert!(collector.candidate_messages(A).is_empty());
    assert!(!collector.prioritize_candidate(A), "duplicate rollout paths cannot be prioritized");
}

#[test]
fn pending_candidate_priority_reports_real_work() {
    let fixture = Fixture::new("candidate-priority");
    fixture.write(A, &metadata_line(A));
    fixture.write(B, &metadata_line(B));
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    collector.reconcile(&BTreeSet::new(), true).unwrap();
    assert_eq!(collector.pending.len(), 2);
    assert!(!collector.prioritize_candidate(C));
    let later = collector.pending[1].clone();
    assert!(collector.prioritize_candidate(&later));
    assert_eq!(collector.pending.front(), Some(&later));
    assert!(collector.prioritize_candidate(&later), "work already at the front is still pending");
    assert_eq!(collector.pending.len(), 2);
    wait_until(&mut collector, |c| c.active_coverage_complete());
    assert!(!collector.prioritize_candidate(&later));
}

#[test]
fn candidate_replay_caps_its_offsets_io_messages_and_utf8_text() {
    let fixture = Fixture::new("candidate-budgets");
    let mut body = metadata_line(A);
    for turn in 1..=128 {
        let text = format!("Synthetic request {turn:03} 多字节 ").repeat(640);
        body += &json_line(serde_json::json!({"type":"response_item","payload":{
            "type":"message","role":"user","content":[{"type":"input_text","text":text}]}}));
    }
    fixture.write(A, &body);
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |c| c.live_can_bind(A));
    assert_eq!(collector.tails[A].candidate_rows.len(), CANDIDATE_ROWS);
    let evidence = collector.candidate_messages(A);
    assert!(!evidence.is_empty());
    assert!(evidence.len() <= LIVE_MAX_MESSAGES);
    assert!(evidence.iter().map(|m| m.text.len()).sum::<usize>() <= CANDIDATE_BYTES);
    assert!(evidence.iter().any(|m| m.turn == 1) && evidence.iter().any(|m| m.turn == 128));
    // The oldest of the 96 recent offsets cannot fit alongside newer rows in the I/O allowance.
    assert!(!evidence.iter().any(|m| m.turn == 33));
    for m in &evidence {
        let original = format!("Synthetic request {:03} 多字节 ",m.turn).repeat(640);
        assert!(original.contains(&m.text));
    }
}

#[test]
fn live_oversized_tool_record_and_old_turns_keep_active_ready() {
    let fixture = Fixture::new("live-large-non-body");
    let meaningful = |label: &str| format!("{label} {}", "保留当前指纹并遵守顺序。".repeat(650));
    let mut body = metadata_line(A) + &message_line(&meaningful("first"));
    for turn in 1..=14 {
        body.push_str(&json_line(serde_json::json!({"type":"event_msg","payload":{"type":"task_started"}})));
        body.push_str(&message_line(&meaningful(&format!("turn-{turn}"))));
    }
    body.push_str("{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call_output\",\"output\":\"");
    body.extend(std::iter::repeat_n('x', PASS_BUDGET as usize + 42));
    body.push_str("\"}}\n");
    body.push_str("{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_image\",\"image_url\":\"data:image/png;base64,");
    body.extend(std::iter::repeat_n('A', PASS_BUDGET as usize + 13));
    body.push_str("\"},{\"type\":\"input_text\",\"text\":\"The corroborating text after the large inline image must survive.\"}]}}\n");
    body.push_str(&token_line("2026-11-30T09:20:30Z",75));
    fixture.write(A, &body);
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |reader| reader.active_coverage_complete());
    let session = collector.session(A).unwrap();
    assert_eq!(session.context_tokens,Some(75));
    let retained = &session.messages;
    assert!(retained.iter().any(|message| message.text.starts_with("first")));
    assert!(retained.iter().any(|message| message.text.starts_with("turn-14")));
    assert!(retained.iter().any(|message| message.text.starts_with("The corroborating text")));
    assert!(!retained.iter().any(|message| (1..7).contains(&message.turn)));
    assert!(retained.iter().map(|message| message.text.len()).sum::<usize>() <= LIVE_WINDOW_BYTES);
    assert_eq!(collector.diagnostics().live_large_non_body_skipped,2);
    assert!(!oversized_non_body(br#"{"type":"response_item","payload":{"type":"message","content":[{"type":"function_call_output""#));
}

#[test]
fn live_multi_image_and_compaction_history_keep_current_usage_available() {
    let fixture = Fixture::new("multi-image-compaction");
    let image = "A".repeat(2 * LINE_BUDGET);
    let image_part = format!(r#"{{"type":"input_image","image_url":"data:image/png;base64,{image}"}}"#);
    let parts = [
        r#"{"type":"input_text","text":"Synthetic first text"}"#, &image_part,
        r#"{"type":"input_text","text":"Synthetic middle text"}"#, &image_part,
        &image_part, r#"{"type":"input_text","text":"Synthetic final text"}"#,
    ].join(",");
    let message = format!("{{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":[{parts}]}}}}\n");
    let history = serde_json::json!([{"content":format!("{}{}","Quoted ] and braces }} and an escaped quote \" ", image)}]);
    let compaction = format!("{{\"type\":\"compacted\",\"payload\":{{\"replacement_history\":{history},\"thread_id\":\"{A}\",\"id\":\"synthetic-dedup\"}}}}\n");
    let duplicate = json_line(serde_json::json!({"type":"event_msg","payload":{"type":"context_compacted","id":"synthetic-dedup"}}));
    fixture.write(A, &(metadata_line(A) + &message + &compaction + &duplicate + &token_line("2026-12-01T09:20:30Z",75)));
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    for _ in 0..8 { collector.refresh().unwrap(); }
    assert!(collector.active_coverage_complete(), "a multi-image message and compacted history must be readable");
    let session = collector.session(A).unwrap();
    assert_eq!(session.context_tokens,Some(75));
    assert_eq!(session.compaction_records,1);
    assert_eq!(session.messages.len(),1);
    assert_eq!(session.messages[0].text,"Synthetic first text\nSynthetic middle text\nSynthetic final text");
    assert_eq!(collector.diagnostics().live_large_unclassified,0);
}

#[test]
fn oversized_compaction_keeps_its_original_workbench_turn() {
    let fixture = Fixture::new("compaction-original-turn");
    let started = |turn_id| json_line(serde_json::json!({"type":"event_msg","payload":{"type":"task_started","turn_id":turn_id}}));
    let started = started("first-turn") + &started("second-turn");
    let stamp = "2026-12-01T09:20:30Z";
    for (id, size) in [(A,8), (B,LINE_BUDGET + 20)] {
        let history = serde_json::json!([{"content":"x".repeat(size)}]);
        let compacted = format!(
            "{{\"type\":\"compacted\",\"timestamp\":\"{stamp}\",\"payload\":{{\"replacement_history\":{history},\"id\":\"synthetic\",\"turn_id\":\"first-turn\"}}}}\n"
        );
        fixture.write(id, &(metadata_line(id) + &started + &compacted));
    }
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    wait_until(&mut collector, |c| c.active_coverage_complete());
    for id in [A,B] {
        let workbench = collector.workbench_snapshot(id).unwrap();
        let trace = workbench["trace"].as_array().unwrap().iter().find(|row| row["label"] == "context-compacted").unwrap();
        assert_eq!(trace["turn"],1);
        assert_eq!(trace["at"],stamp);
    }
}

#[test]
fn oversized_compactions_reject_foreign_threads_and_malformed_arrays() {
    let fixture = Fixture::new("compaction-reject");
    let padding = "a".repeat(LINE_BUDGET + 200);
    let record = |id: &str, history: &str| format!(
        "{{\"type\":\"compacted\",\"payload\":{{\"replacement_history\":{history},\"thread_id\":\"{id}\"}}}}\n"
    );
    let valid = format!(r#"["{padding}"]"#);
    let malformed = format!(r#"["{padding}",{{"type":}}]"#);
    let usage = token_line("2026-12-01T09:20:30Z",75);
    fixture.write(A, &(metadata_line(A) + &record(B,&valid) + &usage));
    fixture.write(B, &(metadata_line(B) + &record(B,&malformed) + &usage));
    let mut collector = Collector::open_live(fixture.0.clone()).unwrap();
    for _ in 0..5 { collector.refresh().unwrap(); }
    assert!(!collector.active_coverage_complete());
    for id in [A,B] {
        let session = collector.session(id).unwrap();
        assert_eq!(session.compaction_records,0);
        assert_eq!(session.context_tokens,Some(75));
        assert!(!collector.live_can_bind(id));
    }
}

#[test]
fn fingerprint_batches_release_text_and_replay_by_epoch() {
    let fixture = Fixture::new("fingerprint-batches");
    let first = message_line("Synthetic completed assistant segment, alpha.");
    let second = message_line("Synthetic completed assistant segment, beta.");
    let path = fixture.write(A, &format!("{}{first}", metadata_line(A)));
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    let initial_epoch = collector.session(A).unwrap().fingerprint_epoch;
    assert_eq!(collector.take_messages(A).len(), 1);
    assert!(collector.session(A).unwrap().messages.is_empty());
    assert!(collector.coverage_complete());

    append(&path, &second);
    wait_until(&mut collector, |reader| {
        reader
            .session(A)
            .is_some_and(|entry| !entry.messages.is_empty())
    });
    assert_eq!(
        collector.session(A).unwrap().fingerprint_epoch,
        initial_epoch
    );
    assert_eq!(collector.take_messages(A).len(), 1);

    collector.replay_fingerprints();
    assert!(!collector.coverage_complete());
    collector.refresh().unwrap();
    assert_ne!(
        collector.session(A).unwrap().fingerprint_epoch,
        initial_epoch
    );
    assert_eq!(collector.take_messages(A).len(), 2);
    fixture_report(serde_json::json!({
        "source":"viewer-owned-fingerprint-batch-fixture",
        "transferredTextReleased":true,"incrementalEpochStable":true,"workerLossReplay":true
    }));
}

#[test]
fn fingerprint_byte_batch_resumes_without_counting_assistant_twice() {
    let fixture = Fixture::new("fingerprint-byte-continuation");
    let size = FINGERPRINT_BUDGET / 3 + 1;
    let first = message_line(&"a".repeat(size));
    let second = message_line(&"b".repeat(size));
    let third = message_line(&"c".repeat(size));
    fixture.write(
        A,
        &(metadata_line(A) + &first + &second + &third + &token_line("2026-11-30T09:20:10Z", 55)),
    );
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    let first = collector.session(A).unwrap();
    let epoch = first.fingerprint_epoch;
    assert_eq!(first.assistant_completion.count, 2);
    assert_eq!(first.context_tokens, None);
    assert!(!collector.coverage_complete());
    assert_eq!(collector.take_messages(A).len(), 2);

    collector.refresh().unwrap();
    let complete = collector.session(A).unwrap();
    assert_eq!(complete.fingerprint_epoch, epoch);
    assert_eq!(complete.assistant_completion.count, 3);
    assert_eq!(complete.context_tokens, Some(55));
    assert!(collector.coverage_complete());
    let batch = collector.take_messages(A);
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].text, "c".repeat(size));
    collector.refresh().unwrap();
    assert_eq!(collector.session(A).unwrap().assistant_completion.count, 3);
    fixture_report(serde_json::json!({
        "source": "viewer-owned-fingerprint-byte-continuation",
        "normalByteBatchResumes": true, "assistantCountExact": true, "followingUsageAvailable": true
    }));
}

#[test]
fn fingerprint_message_batch_resumes_without_advancing_turn_twice() {
    let fixture = Fixture::new("fingerprint-count-continuation");
    let assistant = message_line("Completed assistant message.");
    let user = json_line(serde_json::json!({
        "type": "response_item", "payload": {
            "type": "message", "role": "user", "content": [{"type":"input_text", "text":"Next turn."}]
        }
    }));
    fixture.write(
        A,
        &(metadata_line(A)
            + &assistant.repeat(MAX_FINGERPRINT_BATCH_MESSAGES)
            + &user
            + &assistant),
    );
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    assert!(!collector.coverage_complete());
    assert_eq!(
        collector.take_messages(A).len(),
        MAX_FINGERPRINT_BATCH_MESSAGES
    );

    collector.refresh().unwrap();
    assert!(collector.coverage_complete());
    assert_eq!(
        collector.session(A).unwrap().assistant_completion.count,
        MAX_FINGERPRINT_BATCH_MESSAGES as u64 + 1
    );
    let batch = collector.take_messages(A);
    assert_eq!(batch.len(), 2);
    assert_eq!((batch[0].role.as_str(), batch[0].turn), ("user", 1));
    assert_eq!((batch[1].role.as_str(), batch[1].turn), ("assistant", 1));
    fixture_report(serde_json::json!({
        "source": "viewer-owned-fingerprint-count-continuation",
        "normalCountBatchResumes": true, "turnAndMessageOrderRetained": true
    }));
}

#[test]
fn native_watch_latency_samples() {
    let fixture = Fixture::new("latency");
    let mut collector = Collector::open(fixture.0.clone()).unwrap();
    collector.refresh().unwrap();
    let mut discoveries = Vec::new();
    let mut tails = Vec::new();
    for sample in 1..=20 {
        let id = format!("12345678-1234-4234-8234-{sample:012x}");
        let path = fixture.write(&id, &metadata_line(&id));
        discoveries.push(wait_until(&mut collector, |reader| {
            reader.session(&id).is_some()
        }));
        append(&path, &token_line("2026-11-30T09:20:30Z", sample));
        tails.push(wait_until(&mut collector, |reader| {
            reader
                .session(&id)
                .is_some_and(|entry| entry.context_tokens == Some(sample))
        }));
    }
    assert!(collector.coverage_complete());
    assert_eq!(collector.diagnostics().indexed_sessions, 20);
    fixture_report(serde_json::json!({
        "source":"viewer-owned-watcher-latency-fixture",
        "sampleCountPerOperation":20, "pollingCadenceMs":15,
        "newFileCloseToCollectorSnapshotMs":summary_ms(&mut discoveries),
        "appendedLineCloseToCollectorSnapshotMs":summary_ms(&mut tails),
        "nativeRelevantNotifications":collector.diagnostics().relevant_notifications,
        "timingEndpoint":"collector-snapshot; no renderer or desktop UI paint"
    }));
}

fn summary_ms(samples: &mut [Duration]) -> Value {
    samples.sort_unstable();
    let ms = |value: Duration| value.as_secs_f64() * 1_000.0;
    serde_json::json!({
        "p50": ms(samples[samples.len().div_ceil(2) - 1]),
        "p95": ms(samples[(samples.len() * 95).div_ceil(100) - 1]),
        "maximum": ms(*samples.last().unwrap())
    })
}

#[test]
#[ignore = "requires a Viewer-owned fixture root and two synthetic references from the acceptance wrapper"]
fn exact_desktop_pairs() {
    let refs: Vec<String> =
        serde_json::from_str(&std::env::var("CCV_M1_COLLECTOR_REFERENCES").unwrap()).unwrap();
    assert_eq!(refs.len(), 2);
    assert_ne!(std::env::var("CCV_DISABLE_ROLLOUTS").as_deref(), Ok("1"));
    let runtime = dev_paths::development_runtime_root().unwrap();
    let root = dev_paths::fixture_storage_root(&runtime).unwrap().expect("CCV_TEST_CODEX_HOME is required");
    assert_eq!(platform::canonical_root(&root).unwrap(), root);
    let mut collector = Collector::with_allowed_ids(root, &refs).unwrap();
    let elapsed = wait_until(&mut collector, |reader| reader.coverage_complete());
    let ids: Vec<String> = refs
        .iter()
        .map(|reference| parse_reference(reference).unwrap())
        .collect();
    let observed: Vec<Value> = ids.iter().enumerate().map(|(index, id)| {
        let snapshot = collector.session(&id).unwrap();
        let workbench = collector.workbench_snapshot(id).unwrap();
        assert!(snapshot.context_tokens.is_some());
        assert!(snapshot.context_window.is_some());
        serde_json::json!({
            "alias": if index == 0 { "A" } else { "B" },
            "fileHeaderVerified":true, "contextTokens":snapshot.context_tokens,
            "contextWindow":snapshot.context_window, "threadTokens":snapshot.total_tokens,
            "inputTokens": snapshot.input_tokens, "cachedInputTokens": snapshot.cached_input_tokens,
            "outputTokens": snapshot.output_tokens,
            "sampledAt":snapshot.sampled_at, "quota": snapshot.quota,
            "quotaSampledAt":snapshot.quota_sampled_at,
            "exactRequestCount":snapshot.request_count, "observedCompactionRecords":snapshot.compaction_records,
            "completedMessages":snapshot.messages.len(),
            "m3Workbench": {
                "coverage":workbench["coverage"], "counts":workbench["counts"],
                "trendPoints":workbench["trend"].as_array().map(Vec::len),
                "turns":workbench["turns"].as_array().map(Vec::len),
                "traceRows":workbench["trace"].as_array().map(Vec::len),
                "attachmentSource":workbench["technical"]["attachmentCoverage"],
                "localAttachmentRead":workbench["technical"]["localAttachmentRead"]
            },
            "m2Activity": {
                "source":snapshot.activity.session_source, "accountScope":snapshot.activity.account_scope,
                "recordedRows":snapshot.activity.requests.len(), "totals":snapshot.activity.totals,
                "speed": snapshot.activity.speed, "confirmedCwdPresent":snapshot.activity.cwd.is_some(),
                "model":snapshot.activity.model, "priceTable":snapshot.activity.pricing.version,
                "observedContextChanges":snapshot.activity.changes.len()
            }
        })
    }).collect();
    fixture_report(serde_json::json!({
        "source":"synthetic-rollout-fixture","hostSQLiteOpened":false,"scope":"two generated synthetic thread ids",
        "exactReadMs":elapsed.as_millis(),"sessions":observed,"diagnostics":collector.diagnostics()
    }));

    let seconds = std::env::var("CCV_M1_COLLECTOR_OBSERVE_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    if seconds == 0 {
        return;
    }
    let baseline: Vec<_> = ids
        .iter()
        .map(|id| {
            let session = collector.session(id).unwrap();
            (
                session.sampled_at.clone(),
                session.messages.len(),
                session.request_count,
            )
        })
        .collect();
    let started = Instant::now();
    let wait = Duration::from_secs(seconds.min(120));
    let init_notifications = collector.diagnostics().native_notifications;
    let mut changes = vec![None; ids.len()];
    fixture_report(serde_json::json!({
        "source":"synthetic-rollout-watch", "status":"watch-armed",
        "watchedRoots":collector.diagnostics().watched_roots,"seconds":seconds.min(120)
    }));
    while started.elapsed() < wait {
        collector.refresh().unwrap();
        for (index, id) in ids.iter().enumerate() {
            let Some(session) = collector.session(id) else {
                continue;
            };
            let (stamp, messages, requests) = &baseline[index];
            if session.sampled_at != *stamp
                && session.request_count > *requests
                && session.messages.len() > *messages
            {
                changes[index] = Some(serde_json::json!({
                    "alias":if index == 0 { "A" } else { "B" },
                    "elapsedObservationMs": started.elapsed().as_millis(),
                    "sourceSampledAt":session.sampled_at,
                    "contextTokens":session.context_tokens,"contextWindow":session.context_window,
                    "newRequestRows":session.request_count - requests,
                    "addedCompletedMessages":session.messages.len() - messages,
                    "observedCompactionRecords":session.compaction_records
                }));
            }
        }
        if changes.iter().all(Option::is_some) {
            break;
        }
        std::thread::sleep(Duration::from_millis(75));
    }
    fixture_report(serde_json::json!({
        "source":"synthetic-rollout-watch", "status":"observation-finished",
        "changes":changes,"durationMs":started.elapsed().as_millis(),
        "nativeNotificationCount":collector.diagnostics().native_notifications - init_notifications,
        "collectorDidNotDriveHostUi":true,"hostSQLiteOpened":false
    }));
}
