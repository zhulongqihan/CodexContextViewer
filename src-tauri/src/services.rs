use crate::collectors::{parse_reference, unix_millis, unix_seconds, Collector, SessionSnapshot};
use crate::host::HostTarget;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::{io::AsRawHandle, process::CommandExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    mpsc::{self, Receiver, SyncSender, TrySendError},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

const PROBE_TIMEOUT: Duration = Duration::from_millis(420);
const INDEX_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_VIEW_AGE: Duration = Duration::from_millis(700);
const MAX_PAYLOAD: usize = 16 * 1024 * 1024;

pub struct Services {
    shared: Arc<Mutex<ServiceState>>,
    wake: Option<SyncSender<()>>,
    worker: Mutex<Option<JoinHandle<()>>>,
    evidence_mode: bool,
}

struct ServiceState {
    slots: BTreeMap<String, Slot>,
    enabled: bool,
    stopping: bool,
    identity_probes: Vec<Value>,
    recent: Vec<RecentSession>,
    ledger: Value,
    ledger_seen: Option<Instant>,
    analytics: Value,
    analytics_seen: Option<Instant>,
    workbench_seen: BTreeMap<String, Instant>,
    workbench: BTreeMap<String, (u64, Value)>,
    refresh_requested: bool,
    statistics_epoch: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentSession {
    id: String,
    label: String,
    preview: Option<String>,
    sampled_at: Option<String>,
}

#[derive(Clone)]
struct Request {
    host: HostTarget,
    binding_generation: u64,
    revision: u64,
    pin: Option<String>,
}

struct Slot {
    request: Request,
    view: Value,
    updated: Option<Instant>,
    seen: Instant,
}

impl Services {
    pub fn new(
        data_root: Option<PathBuf>,
        identity_worker: Option<PathBuf>,
        run_root: &Path,
    ) -> Self {
        let data_root = data_root.and_then(validate_storage_root);
        let identity_worker = identity_worker.and_then(|path| local_path(path, true));
        let allowed = allowed_test_ids();
        let enabled = data_root.is_some() && allowed.is_ok();
        let evidence_mode = enabled && allowed.as_ref().is_ok_and(Option::is_some);
        let shared = Arc::new(Mutex::new(ServiceState {
            slots: BTreeMap::new(),
            enabled,
            stopping: false,
            identity_probes: Vec::new(),
            recent: Vec::new(),
            ledger: Value::Null,
            ledger_seen: None,
            analytics: Value::Null,
            analytics_seen: None,
            workbench_seen: BTreeMap::new(),
            workbench: BTreeMap::new(),
            refresh_requested: false,
            statistics_epoch: 0,
        }));
        if let (Some(root), Ok(allowed)) = (data_root, allowed) {
            let (wake, received) = mpsc::sync_channel(1);
            let state = shared.clone();
            let run_root = run_root.to_path_buf();
            let worker = thread::spawn(move || {
                loop_worker(state, received, root, identity_worker, run_root, allowed)
            });
            return Self {
                shared,
                wake: Some(wake),
                worker: Mutex::new(Some(worker)),
                evidence_mode,
            };
        }
        Self {
            shared,
            wake: None,
            worker: Mutex::new(None),
            evidence_mode,
        }
    }

    pub fn snapshot(&self, target: Option<&HostTarget>, binding_generation: u64) -> Value {
        let Some(host) = target else {
            return unknown("no-confirmed-codex-window", binding_generation);
        };
        let now = Instant::now();
        let mut inner = self.shared.lock().expect("service state");
        if !inner.enabled || inner.stopping {
            return unknown("read-only-source-disabled", binding_generation);
        }
        let slot = slot_for(&mut inner.slots, host, binding_generation, now);
        let view = if slot
            .updated
            .is_some_and(|at| now.duration_since(at) <= MAX_VIEW_AGE)
        {
            slot.view.clone()
        } else {
            unknown("identity-verification-pending", binding_generation)
        };
        drop(inner);
        self.signal();
        view
    }

    pub fn pin(&self, target: Option<&HostTarget>, link: &str) -> Result<(), String> {
        let value = link.trim();
        let id = value
            .strip_prefix("codex://threads/")
            .filter(|tail| tail.len() == 36)
            .and_then(parse_reference)
            .ok_or_else(|| "invalid-codex-deep-link".to_string())?;
        self.set_pin(target, Some(id))
    }

    pub fn unpin(&self, target: Option<&HostTarget>) -> Result<(), String> {
        self.set_pin(target, None)
    }

    pub fn recent_sessions(&self) -> Value {
        let state = self.shared.lock().expect("service state");
        json!(state.recent)
    }

    pub fn ledger_snapshot(&self) -> Value {
        let mut state = self.shared.lock().expect("service state");
        state.ledger_seen = Some(Instant::now());
        let ledger = state.ledger.clone();
        drop(state);
        if ledger.is_null() { self.signal(); }
        ledger
    }

    pub fn bound_thread(&self, target: Option<&HostTarget>, generation: u64) -> Option<String> {
        let current = self.snapshot(target, generation);
        matches!(current["status"].as_str(), Some("bound" | "pinned"))
            .then(|| current["threadId"].as_str().and_then(parse_reference)).flatten()
    }

    pub fn workbench_snapshot(&self, target: Option<&HostTarget>, generation: u64) -> Value {
        let mut current = self.snapshot(target, generation);
        if !matches!(current["status"].as_str(), Some("bound" | "pinned")) { return current; }
        if let Some(id) = current["threadId"].as_str().and_then(parse_reference) {
            let mut state = self.shared.lock().expect("service state");
            state.workbench_seen.insert(id.clone(), Instant::now());
            current["diagnostics"] = state.workbench.get(&id).filter(|(revision, _)| current["rolloutRevision"].as_u64() == Some(*revision))
                .map_or(Value::Null, |(_, report)| report.clone());
            drop(state);
            self.signal();
        }
        current
    }

    pub fn local_analytics(&self) -> Value {
        let mut state = self.shared.lock().expect("service state");
        state.analytics_seen = Some(Instant::now());
        let observed = state.analytics.clone();
        drop(state);
        self.signal();
        observed
    }

    pub fn pin_recent(&self, target: Option<&HostTarget>, id: &str) -> Result<(), String> {
        let canonical = parse_reference(id)
            .filter(|canonical| canonical == id)
            .ok_or_else(|| "invalid-local-session".to_owned())?;
        let known = self
            .shared
            .lock()
            .expect("service state")
            .recent
            .iter()
            .any(|session| session.id == canonical);
        if !known {
            return Err("local-session-not-found".into());
        }
        self.set_pin(target, Some(canonical))
    }

    pub fn pin_workbench_thread(&self, target: Option<&HostTarget>, id: &str) -> Result<(), String> {
        let canonical = parse_reference(id).filter(|canonical| canonical == id).ok_or("invalid-local-session")?;
        let known = self.shared.lock().expect("service state").analytics["sessions"].as_array()
            .is_some_and(|sessions| sessions.iter().any(|session| session["threadId"].as_str() == Some(id)));
        if !known { return Err("local-session-not-found".into()); }
        self.set_pin(target,Some(canonical))
    }

    pub fn refresh(&self) {
        self.shared.lock().expect("service state").refresh_requested = true;
        self.signal();
    }

    pub fn cache_status(&self) -> Value {
        let state = self.shared.lock().expect("service state");
        json!({"bytes":statistics_bytes(&state), "source":"viewer-memory", "epoch":state.statistics_epoch})
    }

    pub fn clear_statistics(&self) -> Value {
        let mut state = self.shared.lock().expect("service state");
        let bytes = statistics_bytes(&state);
        state.ledger = Value::Null;
        state.ledger_seen = None;
        state.analytics = Value::Null;
        state.workbench.clear();
        state.analytics_seen = None;
        state.workbench_seen.clear();
        state.statistics_epoch = state.statistics_epoch.wrapping_add(1);
        json!({"bytesCleared":bytes, "bytes":0,"source":"viewer-memory", "epoch":state.statistics_epoch})
    }

    pub fn cli_directory(&self, target: Option<&HostTarget>, generation: u64) -> Option<String> {
        let current = self.snapshot(target, generation);
        matches!(current["status"].as_str(), Some("bound" | "pinned"))
            .then(|| current["activity"]["cwd"].as_str().map(str::to_owned))
            .flatten()
    }

    fn set_pin(&self, target: Option<&HostTarget>, pin: Option<String>) -> Result<(), String> {
        let host = target.ok_or_else(|| "no-confirmed-codex-window".to_string())?;
        let mut inner = self.shared.lock().expect("service state");
        if !inner.enabled || inner.stopping {
            return Err("read-only-source-disabled".into());
        }
        let slot = inner
            .slots
            .get_mut(&host.alias)
            .filter(|slot| same_host(&slot.request.host, host))
            .ok_or_else(|| "window-scope-changed".to_string())?;
        slot.request.pin = pin;
        slot.request.revision = slot.request.revision.wrapping_add(1);
        slot.view = unknown(
            "identity-verification-pending",
            slot.request.binding_generation,
        );
        slot.updated = None;
        drop(inner);
        self.signal();
        Ok(())
    }

    fn signal(&self) {
        if let Some(wake) = &self.wake {
            let _ = wake.try_send(());
        }
    }

    pub fn shutdown(&self) {
        self.shared.lock().expect("service state").stopping = true;
        self.signal();
        if let Some(thread) = self.worker.lock().expect("worker handle").take() {
            let _ = thread.join();
        }
    }

    pub fn identity_probes(&self) -> Vec<Value> {
        self.shared
            .lock()
            .expect("service state")
            .identity_probes
            .clone()
    }

    pub fn evidence_mode(&self) -> bool {
        self.evidence_mode
    }
}

fn statistics_bytes(state: &ServiceState) -> usize {
    let measure = |value: &Value| if value.is_null() { 0 } else { value.to_string().len() };
    measure(&state.ledger) + measure(&state.analytics)
        + state.workbench.values().map(|(_, value)| measure(value)).sum::<usize>()
}

impl Drop for Services {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn same_host(left: &HostTarget, right: &HostTarget) -> bool {
    left.alias == right.alias
        && left.hwnd == right.hwnd
        && left.pid == right.pid
        && left.process_start_file_time == right.process_start_file_time
        && left.window_generation == right.window_generation
}

fn slot_for<'a>(
    slots: &'a mut BTreeMap<String, Slot>,
    host: &HostTarget,
    generation: u64,
    now: Instant,
) -> &'a mut Slot {
    let slot = slots.entry(host.alias.clone()).or_insert_with(|| Slot {
        request: Request {
            host: host.clone(),
            binding_generation: generation,
            revision: 0,
            pin: None,
        },
        view: unknown("identity-verification-pending", generation),
        updated: None,
        seen: now,
    });
    let unchanged_host = same_host(&slot.request.host, host);
    if !unchanged_host || slot.request.binding_generation != generation {
        let pin = if unchanged_host {
            slot.request.pin.take()
        } else {
            None
        };
        slot.request = Request {
            host: host.clone(),
            binding_generation: generation,
            revision: slot.request.revision.wrapping_add(1),
            pin,
        };
        slot.updated = None;
        slot.view = unknown("identity-verification-pending", generation);
    }
    slot.seen = now;
    slot
}

fn unknown(reason: &str, binding_generation: u64) -> Value {
    json!({
        "status": "unknown", "reason": reason, "bindingGeneration": binding_generation,
        "evidenceAlias": null, "usage": null,
    })
}

fn local_path(path: PathBuf, file: bool) -> Option<PathBuf> {
    crate::no_reparse(&path).ok()?;
    let path = path.canonicalize().ok()?;
    let portable_version = crate::PORTABLE_DATA.get()
        .and_then(|_| std::env::current_exe().ok())
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let inside = [crate::source_root(), Some(crate::runtime_root()), portable_version.as_deref()]
    .into_iter()
    .flatten()
    .filter_map(|root| root.canonicalize().ok())
    .any(|root| path.starts_with(root));
    if inside && (if file { path.is_file() } else { path.is_dir() }) {
        Some(path)
    } else {
        None
    }
}

fn validate_storage_root(path: PathBuf) -> Option<PathBuf> {
    if crate::rollouts_disabled() { return None }
    if let Some(fixture) = crate::synthetic_rollout_root().ok()? {
        return path.as_os_str().eq_ignore_ascii_case(fixture.as_os_str()).then_some(fixture);
    }
    if crate::profile_rollout_root().is_some_and(|profile| path.as_os_str().eq_ignore_ascii_case(profile.as_os_str())) {
        crate::no_reparse(&path).ok()?;
        return path.is_dir().then_some(path);
    }
    crate::dev_paths::outside_user_store(&path).then(|| local_path(path.clone(), false)).flatten().map(|_| path)
}

fn allowed_test_ids() -> Result<Option<Vec<String>>, ()> {
    let env = [
        std::env::var("CCV_GATE_THREAD_A").ok(),
        std::env::var("CCV_GATE_THREAD_B").ok(),
    ];
    if env.iter().all(Option::is_none) {
        return Ok(None);
    }
    let ids = env
        .iter()
        .filter_map(|item| item.as_deref().and_then(parse_reference))
        .collect::<Vec<_>>();
    if ids.len() != 2 || ids[0] == ids[1] {
        return Err(());
    }
    Ok(Some(ids))
}

struct IdentityWorker {
    child: Child,
    job: Job,
    requests: Option<SyncSender<Vec<u8>>>,
    replies: Receiver<Value>,
    read: Option<JoinHandle<()>>,
    write: Option<JoinHandle<()>>,
    indexed: Option<(u64, bool, BTreeMap<String, u64>)>,
}

struct Job(HANDLE);

impl Job {
    fn new() -> Option<Self> {
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        let job = Self(handle);
        let mut options: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        options.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let passed = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&options as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&options) as u32,
            )
        };
        (passed != 0).then_some(job)
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

impl IdentityWorker {
    fn start(path: &Path, root: &Path) -> Option<Self> {
        let native_sampler = path.parent()?.join("ContextViewer.Identity.Native.dll");
        local_path(native_sampler, true)?;
        let job = Job::new()?;
        let mut child = Command::new(path)
            .arg("--serve")
            .current_dir(root)
            .env("TEMP", root)
            .env("TMP", root)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle().cast()) } == 0 {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        let mut input = child.stdin.take().expect("piped stdin");
        let output = child.stdout.take().expect("piped stdout");
        let (requests, jobs) = mpsc::sync_channel::<Vec<u8>>(1);
        let (answers, replies) = mpsc::sync_channel::<Value>(1);
        let write = thread::spawn(move || {
            while let Ok(line) = jobs.recv() {
                if input.write_all(&line).and_then(|()| input.flush()).is_err() {
                    break;
                }
            }
        });
        let read = thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = Vec::new();
                let count = match reader.by_ref().take(32769).read_until(b'\n', &mut line) {
                    Ok(count) => count,
                    Err(_) => break,
                };
                if count == 0 || count > 32768 || !line.ends_with(b"\n") {
                    break;
                }
                let Ok(value) = serde_json::from_slice(&line) else {
                    break;
                };
                if answers.try_send(value).is_err() {
                    break;
                }
            }
        });
        Some(Self {
            child,
            job,
            requests: Some(requests),
            replies,
            read: Some(read),
            write: Some(write),
            indexed: None,
        })
    }

    fn request(&mut self, data: Value, timeout: Duration) -> Option<Value> {
        let mut line = serde_json::to_vec(&data).ok()?;
        if line.len() > MAX_PAYLOAD {
            return None;
        }
        line.push(b'\n');
        match self.requests.as_ref()?.try_send(line) {
            Ok(()) => self.replies.recv_timeout(timeout).ok(),
            Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => None,
        }
    }
}

impl Drop for IdentityWorker {
    fn drop(&mut self) {
        self.requests.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(handle) = self.read.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.write.take() {
            let _ = handle.join();
        }
        let _ = &self.job;
    }
}

fn view(
    collector: &Collector,
    session: &SessionSnapshot,
    request: &Request,
    kind: &str,
    pinned: bool,
    allowed: Option<&[String]>,
) -> Value {
    let alias = allowed
        .and_then(|list| list.iter().position(|id| id == &session.thread_id))
        .map(|i| if i == 0 { "A" } else { "B" });
    let now = unix_millis() / 1000;
    let quota_started = Instant::now();
    let quota = collector.latest_account_quota(session);
    let quota_ms = quota_started.elapsed().as_secs_f64() * 1000.0;
    let sampled = quota.quota_sampled_at.as_deref().and_then(unix_seconds);
    let fresh = sampled.is_some_and(|seconds| seconds <= now && now.saturating_sub(seconds) <= 900);
    let quota_state = if quota.quota.is_empty() {
        "unknown"
    } else if fresh
        && quota
            .quota
            .iter()
            .any(|item| item.resets_at.is_some_and(|at| at > now))
    {
        "observed"
    } else {
        "stale"
    };
    let mut windows = quota.quota.clone();
    for item in &mut windows {
        if !fresh || item.resets_at.is_none_or(|at| at <= now) {
            item.pace_delta_percent = None;
            item.estimated_exhaustion_at = None;
            item.projected_remaining_tokens = None;
        }
    }
    json!({
        "status": if pinned { "pinned" } else { "bound" },
        "matchKind": kind,
        "bindingGeneration": request.binding_generation,
        "threadId": allowed.is_none().then_some(&session.thread_id),
        "rolloutRevision": allowed.is_none().then_some(session.generation),
        "evidenceAlias": alias,
        "completionEvidence": alias.map(|_| json!({
            "assistantCompletedAt": session.assistant_completion.source_at,
            "assistantLineObservedUnixMs": session.assistant_completion.observed_unix_ms,
            "assistantCompletionCount": session.assistant_completion.count,
            "liveCheckReply": session.assistant_completion.live_check_reply,
        })),
        "usage": {
            "contextTokens": session.context_tokens, "contextWindow": session.context_window,
            "inputTokens": session.input_tokens, "cachedInputTokens": session.cached_input_tokens,
            "outputTokens": session.output_tokens, "totalTokens": session.total_tokens,
            "sampledAt": session.sampled_at,
            "estimatedUsd": session.activity.totals.estimated_usd,
            "cacheSavingsUsd": session.activity.totals.cache_savings_usd
        },
        "quota": {
            "source": "rollout-account-snapshot", "sampledAt": quota.quota_sampled_at,
            "windows": windows, "sourceStatus": quota_state,
            "accountScope": session.activity.account_scope, "planType": quota.quota_plan_type, "sampleMillis":quota_ms
        },
        "activity": session.activity, "compactionRecords": session.compaction_records
    })
}

fn recent_sessions(collector: &Collector) -> Vec<RecentSession> {
    let mut sessions: Vec<_> = collector
        .sessions()
        .filter(|snapshot| snapshot.activity.sampled_at.is_some())
        .collect();
    sessions.sort_by(|left, right| {
        let stamp = |session: &SessionSnapshot| {
            session
                .activity
                .sampled_at
                .as_deref()
                .and_then(unix_seconds)
        };
        stamp(right)
            .cmp(&stamp(left))
            .then_with(|| right.thread_id.cmp(&left.thread_id))
    });
    sessions
        .into_iter()
        .take(30)
        .map(|snapshot| {
            let project = snapshot
                .activity
                .cwd
                .as_deref()
                .and_then(|directory| Path::new(directory).file_name())
                .and_then(|name| name.to_str())
                .map(|name| name.chars().take(34).collect::<String>());
            RecentSession {
                id: snapshot.thread_id.clone(),
                label: project.unwrap_or_else(|| snapshot.thread_id[..8].to_owned()),
                preview: snapshot.recent_preview.clone(),
                sampled_at: snapshot.activity.sampled_at.clone(),
            }
        })
        .collect()
}

fn publish(state: &Mutex<ServiceState>, request: &Request, value: Value) {
    let mut state = state.lock().expect("service state");
    if let Some(slot) = state.slots.get_mut(&request.host.alias) {
        if same_host(&slot.request.host, &request.host)
            && slot.request.binding_generation == request.binding_generation
            && slot.request.revision == request.revision
        {
            slot.updated = Some(Instant::now());
            slot.view = value;
        }
    }
}

fn send_catalog(
    worker: &mut IdentityWorker,
    op: &str,
    generation: u64,
    coverage: bool,
    threads: Vec<Value>,
    removed: Vec<String>,
    active_scope: bool,
) -> Option<()> {
    let response = worker.request(
        json!({
            "op": op, "indexGeneration": generation, "coverageComplete": coverage,
            "threads": threads, "removedThreadIds": removed,
            "activeScope": active_scope,
        }),
        INDEX_TIMEOUT,
    )?;
    (response.get("status").and_then(Value::as_str) == Some("indexed")
        && response.get("indexGeneration").and_then(Value::as_u64) == Some(generation))
    .then_some(())
}

fn update_index(worker: &mut IdentityWorker, collector: &mut Collector) -> Option<u64> {
    let coverage = collector.coverage_complete();
    let epoch = collector
        .fingerprint_catalog()
        .map(|(id, epoch)| (id.to_owned(), epoch))
        .collect::<BTreeMap<_, _>>();
    let pending = collector
        .sessions()
        .filter(|session| !session.messages.is_empty())
        .map(|session| session.thread_id.clone())
        .collect::<Vec<_>>();
    if let Some((generation, previous_coverage, known)) = &worker.indexed {
        if *previous_coverage == coverage && *known == epoch && pending.is_empty() {
            return Some(*generation);
        }
    }

    let (mut generation, previous) = if let Some((generation, _, known)) = &worker.indexed {
        (*generation, known.clone())
    } else {
        send_catalog(worker, "index", 1, false, vec![], vec![], false)?;
        (1, BTreeMap::new())
    };
    let removed = previous
        .keys()
        .filter(|id| !epoch.contains_key(*id))
        .cloned()
        .collect();
    let mut batch = Vec::new();
    let mut size = 0usize;
    for (id, file_epoch) in &epoch {
        let replace = previous.get(id) != Some(file_epoch);
        let messages = collector.take_messages(id);
        if !replace && messages.is_empty() {
            continue;
        }
        let bytes = messages
            .iter()
            .map(|message| 6 * message.text.len() + 128)
            .sum::<usize>()
            + 128;
        if !batch.is_empty() && size + bytes > 2 * 1024 * 1024 {
            generation += 1;
            send_catalog(
                worker,
                "delta",
                generation,
                false,
                std::mem::take(&mut batch),
                vec![],
                false,
            )?;
            size = 0;
        }
        batch.push(json!({ "id": id, "replace": replace, "messages": messages }));
        size += bytes;
    }
    generation += 1;
    send_catalog(worker, "delta", generation, coverage, batch, removed, false)?;
    worker.indexed = Some((generation, coverage, epoch));
    Some(generation)
}

fn update_live_index(worker: &mut IdentityWorker, collector: &Collector) -> Option<(u64, bool)> {
    let (mut generation, mut acknowledged, mut indexed) = if let Some(prior) = &worker.indexed {
        prior.clone()
    } else {
        send_catalog(worker, "index", 1, false, vec![], vec![], true)?;
        (1, false, BTreeMap::new())
    };
    let available = collector.live_fingerprint_catalog();
    let current: BTreeSet<_> = available.iter().map(|(id, _, _)| *id).collect();
    let removed: Vec<_> = indexed.keys().filter(|id| !current.contains(id.as_str())).cloned().collect();
    for id in &removed { indexed.remove(id); }
    let mut updates = Vec::new();
    // Limit foreground IPC work so a completed historical tail cannot make a
    // fresh window probe wait for a large batch of hashes.
    for (id, epoch, _) in available.iter().copied().filter(|(id, epoch, _)| indexed.get(*id) != Some(epoch)).take(4).collect::<Vec<_>>() {
        let session = collector.session(id)?;
        updates.push(json!({ "id":id, "replace":true, "messages":session.messages }));
        indexed.insert(id.to_owned(), epoch);
    }
    let coverage = collector.active_coverage_complete()
        && available.iter().filter(|(_, _, active)| *active).all(|(id, epoch, _)| indexed.get(*id) == Some(epoch));
    if !updates.is_empty() || !removed.is_empty() || coverage != acknowledged {
        generation += 1;
        send_catalog(worker, "delta", generation, coverage, updates, removed, true)?;
        acknowledged = coverage;
    }
    worker.indexed = Some((generation, acknowledged, indexed));
    Some((generation, coverage))
}
fn probe(worker: &mut IdentityWorker, request: &Request, index_generation: u64) -> Option<Value> {
    let host = &request.host;
    let hwnd = format!("0x{:X}", host.hwnd);
    let started = host.process_start_file_time.to_string();
    let response = worker.request(json!({
        "op": "probe", "hwnd": hwnd, "pid": host.pid,
        "processStartFileTime": started,
        "windowGeneration": host.window_generation, "bindingGeneration": request.binding_generation,
        "indexGeneration": index_generation
    }), PROBE_TIMEOUT)?;
    if response.get("op").and_then(Value::as_str) != Some("probe")
        || response.get("hwnd").and_then(Value::as_str) != Some(hwnd.as_str())
        || response.get("pid").and_then(Value::as_u64) != Some(u64::from(host.pid))
        || response.get("processStartFileTime").and_then(Value::as_str) != Some(started.as_str())
        || response.get("windowGeneration").and_then(Value::as_u64) != Some(host.window_generation)
        || response.get("bindingGeneration").and_then(Value::as_u64)
            != Some(request.binding_generation)
        || response.get("indexGeneration").and_then(Value::as_u64) != Some(index_generation)
    {
        return None;
    }
    Some(response)
}

fn record_probe(
    state: &Mutex<ServiceState>,
    request: &Request,
    began: Instant,
    reply: Option<&Value>,
) {
    let mut state = state.lock().expect("service state");
    if state.identity_probes.len() >= 3000 {
        return;
    }
    let timing = |key: &str| {
        reply
            .and_then(|value| value[key].as_f64())
            .filter(|ms| *ms > 0.0)
    };
    let bound = reply.is_some_and(|reply| reply["status"] == "bound");
    state.identity_probes.push(json!({
        "windowAlias": request.host.alias, "bindingGeneration": request.binding_generation,
        "atUnixMs": unix_millis(), "elapsedMs": began.elapsed().as_millis() as u64,
        "firstSampleMs": timing("firstSampleMs"), "secondSampleMs": timing("secondSampleMs"),
        "status": if bound { "bound" } else { "unknown" }, "received": reply.is_some(),
    }));
}

fn loop_worker(
    state: Arc<Mutex<ServiceState>>,
    wake: Receiver<()>,
    root: PathBuf,
    identity_path: Option<PathBuf>,
    temp: PathBuf,
    allowed: Option<Vec<String>>,
) {
    let open = || {
        match allowed.as_deref() {
            Some(ids) => Collector::with_allowed_ids(root.clone(), ids),
            None => Collector::open_live(root.clone()),
        }
        .ok()
    };
    let mut collector: Option<Collector> = None;
    let mut worker = None;
    let automatic_index = identity_path.is_some();
    let live = allowed.is_none();
    let mut retry_worker_at = Instant::now();
    let mut catalog_revision = None;
    let mut analytics_revision = None;
    let mut last_analytics = None::<Instant>;
    loop {
        let seeding = live && collector.as_ref().is_none_or(Collector::active_seeding_pending);
        let _ = wake.recv_timeout(Duration::from_millis(if seeding { 30 } else { 160 }));
        let (requests, refresh, statistics_epoch) = {
            let mut state = state.lock().expect("service state");
            if state.stopping {
                break;
            }
            let refresh = std::mem::take(&mut state.refresh_requested);
            let requests = state
                .slots
                .values()
                .filter(|slot| slot.seen.elapsed() < Duration::from_secs(2))
                .map(|slot| slot.request.clone())
                .collect::<Vec<_>>();
            (requests, refresh, state.statistics_epoch)
        };
        if requests.is_empty() && allowed.is_some() && !refresh {
            continue;
        }
        if collector.is_none() {
            collector = open();
        }
        let Some(collector) = &mut collector else {
            for request in requests {
                publish(
                    &state,
                    &request,
                    unknown("rollout-source-unavailable", request.binding_generation),
                );
            }
            continue;
        };
        if refresh {
            collector.rescan_next_refresh();
        }
        if collector.refresh().is_err() {
            for request in requests {
                publish(
                    &state,
                    &request,
                    unknown("rollout-read-failed", request.binding_generation),
                );
            }
            if worker.take().is_some() {
                if allowed.is_some() {
                    collector.replay_fingerprints();
                }
            }
            continue;
        }
        let revision = collector.catalog_revision();
        let missing_ledger = {
            let current = state.lock().expect("service state");
            current.ledger.is_null() && current.ledger_seen.is_some_and(|seen| seen.elapsed() < Duration::from_secs(3))
        };
        if catalog_revision != Some(revision) || missing_ledger {
            let recent = recent_sessions(collector);
            let ledger = collector.ledger_snapshot();
            let mut current = state.lock().expect("service state");
            current.recent = recent;
            if current.statistics_epoch == statistics_epoch { current.ledger = ledger; }
            catalog_revision = Some(revision);
        }
        let (want_analytics, missing_workbench) = {
            let mut state = state.lock().expect("service state");
            state.workbench_seen.retain(|_, last| last.elapsed() < Duration::from_secs(3));
            let seen = state.workbench_seen.keys().cloned().collect::<Vec<_>>();
            state.workbench.retain(|id, _| seen.contains(id));
            let needs = seen.into_iter().filter_map(|id| {
                let revision = collector.session(&id)?.generation;
                (state.workbench.get(&id).is_none_or(|(cached, _)| *cached != revision)).then_some((id,revision))
            }).collect::<Vec<_>>();
            let want = state.analytics_seen.is_some_and(|seen| seen.elapsed() < Duration::from_secs(5));
            if state.analytics.is_null() { analytics_revision = None; }
            (want, needs)
        };
        if want_analytics && analytics_revision != Some(revision)
            && last_analytics.is_none_or(|at| at.elapsed() >= Duration::from_millis(750))
        {
            let snapshot = collector.local_analytics();
            let mut current = state.lock().expect("service state");
            if current.statistics_epoch == statistics_epoch {
                current.analytics = snapshot;
                analytics_revision = Some(revision);
                last_analytics = Some(Instant::now());
            }
        }
        for (id, revision) in missing_workbench {
            if let Some(view) = collector.workbench_snapshot(&id) {
                let mut current = state.lock().expect("service state");
                if current.statistics_epoch == statistics_epoch { current.workbench.insert(id,(revision,view)); }
            }
        }
        if automatic_index && worker.is_none() && Instant::now() >= retry_worker_at {
            worker = identity_path
                .as_ref()
                .and_then(|path| IdentityWorker::start(path, &temp));
            retry_worker_at = Instant::now() + Duration::from_millis(800);
        }
        let indexed = worker.as_mut().and_then(|worker| {
            if live {
                update_live_index(worker, collector)
            } else {
                update_index(worker, collector).map(|index| (index, collector.coverage_complete()))
            }
        });
        if worker.is_some() && indexed.is_none() {
            worker = None;
            if !live {
                collector.replay_fingerprints();
            }
        }
        if !automatic_index && !live {
            let ids = collector
                .sessions()
                .map(|session| session.thread_id.clone())
                .collect::<Vec<_>>();
            for id in ids {
                collector.take_messages(&id);
            }
        }
        for request in requests {
            let generation = request.binding_generation;
            let mut sample_ms = None;
            let mut value = if let Some(id) = &request.pin {
                collector
                    .session(id)
                    .map(|session| {
                        view(
                            collector,
                            session,
                            &request,
                            "manual",
                            true,
                            allowed.as_deref(),
                        )
                    })
                    .unwrap_or_else(|| unknown("fixed-record-unavailable", generation))
            } else if !automatic_index {
                unknown("fingerprint-index-unavailable", generation)
            } else if indexed.is_some_and(|(_, ready)| !ready) {
                unknown("candidate-coverage-incomplete", generation)
            } else {
                let reply = if let (Some(worker), Some((index, true))) = (worker.as_mut(), indexed) {
                    let began = Instant::now();
                    let reply = probe(worker, &request, index);
                    sample_ms = Some(began.elapsed().as_millis() as u64);
                    if allowed.is_some() {
                        record_probe(&state, &request, began, reply.as_ref());
                    }
                    reply
                } else {
                    None
                };
                match reply {
                    Some(reply) if reply["status"] == "bound" => {
                        let match_kind = match reply["matchKind"].as_str() {
                            Some("segments") => "segments",
                            Some("exact") => "exact",
                            _ => "unknown",
                        };
                        reply["threadId"]
                            .as_str()
                            .filter(|_| match_kind != "unknown")
                            .filter(|id| !live || collector.live_can_bind(id))
                            .and_then(|id| collector.session(id))
                            .map(|session| {
                                view(
                                    collector,
                                    session,
                                    &request,
                                    match_kind,
                                    false,
                                    allowed.as_deref(),
                                )
                            })
                            .unwrap_or_else(|| unknown("matched-record-unavailable", generation))
                    }
                    Some(reply) => {
                        let reason = reply["reason"]
                            .as_str()
                            .filter(|reason| {
                                !reason.is_empty()
                                    && reason.len() <= 64
                                    && reason
                                        .bytes()
                                        .all(|byte| byte == b'-' || byte.is_ascii_lowercase())
                            })
                            .unwrap_or("identity-unconfirmed");
                        unknown(reason, generation)
                    }
                    None => {
                        if worker.take().is_some() {
                            if !live {
                                collector.replay_fingerprints();
                            }
                        }
                        unknown("identity-worker-unavailable-or-timeout", generation)
                    }
                }
            };
            value["sampleMillis"] = json!(sample_ms);
            publish(&state, &request, value);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    fn target() -> HostTarget {
        HostTarget {
            alias: "A".into(),
            hwnd: 4,
            pid: 10,
            process_start_file_time: 100,
            window_generation: 1,
        }
    }

    #[test]
    fn previous_generation_cannot_publish() {
        let state = Mutex::new(ServiceState {
            slots: BTreeMap::new(),
            enabled: true,
            stopping: false,
            identity_probes: Vec::new(),
            recent: Vec::new(),
            ledger: Value::Null,
            ledger_seen: None,
            analytics: Value::Null,
            analytics_seen: None,
            workbench_seen: BTreeMap::new(),
            workbench: BTreeMap::new(),
            refresh_requested: false,
            statistics_epoch: 0,
        });
        let target = target();
        let prior = slot_for(&mut state.lock().unwrap().slots, &target, 1, Instant::now())
            .request
            .clone();
        slot_for(&mut state.lock().unwrap().slots, &target, 2, Instant::now());
        publish(&state, &prior, json!({"status":"bound","usage":123}));
        assert_eq!(state.lock().unwrap().slots["A"].view["status"], "unknown");
    }

    #[test]
    fn clearing_statistics_keeps_session_bindings_and_recent_index() {
        let service = Services::new(None,None,crate::runtime_root());
        let target = target();
        {
            let mut state = service.shared.lock().unwrap();
            let slot = slot_for(&mut state.slots,&target,1,Instant::now());
            slot.request.pin = Some("fixture".into());
            state.recent.push(RecentSession { id:"fixture".into(),label:"fixture".into(),preview:None,sampled_at:None });
            state.ledger = json!({"tokens":15});
            state.analytics = json!({"days":[1,2]});
            state.workbench.insert("fixture".into(),(4,json!({"samples":12})));
            state.ledger_seen = Some(Instant::now());
            state.analytics_seen = Some(Instant::now());
        }
        let before = service.cache_status()["bytes"].as_u64().unwrap();
        assert!(before > 0);
        assert_eq!(service.clear_statistics()["bytesCleared"],before);
        assert_eq!(service.cache_status()["bytes"],0);
        let state = service.shared.lock().unwrap();
        assert_eq!(state.slots["A"].request.pin.as_deref(),Some("fixture"));
        assert_eq!(state.recent[0].id,"fixture");
    }

    #[test]
    fn pin_is_per_window_instance_and_survives_thread_signal() {
        let mut slots = BTreeMap::new();
        let mut host = target();
        slot_for(&mut slots, &host, 1, Instant::now()).request.pin = Some("test".into());
        assert!(slot_for(&mut slots, &host, 2, Instant::now())
            .request
            .pin
            .is_some());
        host.window_generation = 2;
        assert!(slot_for(&mut slots, &host, 3, Instant::now())
            .request
            .pin
            .is_none());
    }
}
