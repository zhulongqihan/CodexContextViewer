use crate::collectors::{parse_reference, quota_sample_current, unix_millis, unix_seconds, Collector, SessionSnapshot};
use crate::host::HostTarget;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::{io::AsRawHandle, process::CommandExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    mpsc::{self, Receiver, RecvTimeoutError, SyncSender},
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

#[path = "analytics_query.rs"]
mod analytics_query;
#[path = "navigation.rs"]
mod navigation;

const PROBE_TIMEOUT: Duration = Duration::from_millis(420);
const INDEX_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_VIEW_AGE: Duration = Duration::from_millis(700);
const ANALYTICS_CACHE_IDLE: Duration = Duration::from_secs(5);
const WORKBENCH_CACHE_IDLE: Duration = Duration::from_secs(3);
const MAX_PAYLOAD: usize = 16 * 1024 * 1024;
const SESSION_PAGE: usize = 30;

pub struct Services {
    shared: Arc<Mutex<ServiceState>>,
    worker: Mutex<Option<ServiceWorker>>,
    resume_source: Option<(Option<PathBuf>, PathBuf)>,
    evidence_mode: bool,
}

struct ServiceWorker {
    wake: SyncSender<()>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
struct ServiceState {
    slots: BTreeMap<String, Slot>,
    quick_request: Option<(String, u64)>,
    enabled: bool,
    stopping: bool,
    identity_probes: Vec<Value>,
    history: Arc<Vec<RecentSession>>,
    ledger: Value,
    ledger_seen: Option<Instant>,
    analytics: Arc<Value>,
    analytics_version: u64,
    analytics_seen: Option<Instant>,
    workbench_seen: BTreeMap<String, Instant>,
    workbench: BTreeMap<String, (u64, Value)>,
    refresh_requested: bool,
    statistics_epoch: u64,
    source_open: bool,
    source_failed: bool,
    indexed_count: usize,
    candidate_count: usize,
    indexing: bool,
    candidate_wait_reason: Option<&'static str>,
    history_indexing: bool,
}

impl ServiceState {
    fn active_requests(&self) -> Vec<Request> {
        let mut requests: Vec<_> = self.slots.values().filter(|slot| slot.seen.is_some_and(|seen| seen.elapsed() < Duration::from_secs(2)))
            .map(|slot| slot.request.clone()).collect();
        if let Some((alias, generation)) = &self.quick_request {
            if let Some(at) = requests.iter().position(|r| &r.host.alias == alias && r.binding_generation == *generation) {
                requests.swap(0, at);
            }
        }
        requests
    }

    fn expire_view_caches(&mut self) {
        if self.ledger_seen.is_some_and(|seen| seen.elapsed() >= WORKBENCH_CACHE_IDLE) {
            self.ledger = Value::Null;
            self.ledger_seen = None;
        }
        if self.analytics_seen.is_some_and(|seen| seen.elapsed() >= ANALYTICS_CACHE_IDLE) {
            self.analytics = Arc::new(Value::Null);
            self.analytics_seen = None;
        }
        self.workbench_seen.retain(|_, seen| seen.elapsed() < WORKBENCH_CACHE_IDLE);
        let requested = &self.workbench_seen;
        self.workbench.retain(|id, _| requested.contains_key(id));
    }
}

#[derive(Clone, Serialize)]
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
    seen: Option<Instant>,
}

impl Services {
    pub fn quick_match(&self, host: &HostTarget, expected: u64) -> Result<u64, String> {
        let mut state = self.shared.lock().expect("service state");
        if !state.enabled || state.stopping { return Err("read-only-source-disabled".into()); }
        let pending = state.quick_request.as_ref()
            .is_some_and(|(alias, generation)| alias == &host.alias && *generation == expected);
        if let Some(slot) = state.slots.get(&host.alias) {
            if !same_host(&slot.request.host, host) || slot.request.binding_generation != expected {
                return Err("window-scope-changed".into());
            }
            if slot.request.pin.is_some() { return Err("window-is-pinned".into()); }
            if pending && slot.updated.is_none() { return Ok(expected); }
        }
        let generation = expected.checked_add(1).ok_or("window-scope-changed")?;
        slot_for(&mut state.slots, host, generation, Instant::now());
        state.quick_request = Some((host.alias.clone(), generation));
        drop(state);
        self.signal();
        Ok(generation)
    }

    pub fn window_changed(&self, alias: &str, target: Option<&HostTarget>, generation: u64) {
        let mut state = self.shared.lock().expect("service state");
        if !state.enabled || state.stopping { return; }
        if let Some(host) = target {
            slot_for(&mut state.slots, host, generation, Instant::now());
            drop(state);
            self.signal();
        } else if let Some(slot) = state.slots.get_mut(alias) {
            slot.seen = None;
            slot.updated = None;
            slot.request.binding_generation = generation;
            slot.request.revision = slot.request.revision.wrapping_add(1);
            slot.view = unknown("identity-verification-pending", generation);
        }
    }

    pub fn new(
        data_root: Option<PathBuf>,
        identity_worker: Option<PathBuf>,
        run_root: &Path,
    ) -> Self {
        Self::new_with_resume(data_root, identity_worker, run_root, false)
    }

    pub fn new_with_resume(
        data_root: Option<PathBuf>,
        identity_worker: Option<PathBuf>,
        run_root: &Path,
        allow_resume: bool,
    ) -> Self {
        let paused = crate::rollouts_disabled();
        let data_root = if paused { None } else { data_root.and_then(validate_storage_root) };
        let identity_worker = identity_worker.and_then(|path| local_path(path, true));
        let allowed = allowed_test_ids();
        let enabled = data_root.is_some() && allowed.is_ok();
        let evidence_mode = enabled && allowed.as_ref().is_ok_and(Option::is_some);
        let resume_source = (allow_resume && paused && matches!(&allowed, Ok(None)))
            .then(|| (identity_worker.clone(), run_root.to_path_buf()));
        let shared = Arc::new(Mutex::new(ServiceState { enabled, ..ServiceState::default() }));
        let worker = match (data_root, allowed) {
            (Some(root), Ok(allowed)) => Some(Self::start_worker(shared.clone(), root, identity_worker, run_root.to_path_buf(), allowed)),
            _ => None,
        };
        Self { shared, worker: Mutex::new(worker), resume_source, evidence_mode }
    }

    fn start_worker(shared: Arc<Mutex<ServiceState>>, root: PathBuf, identity_worker: Option<PathBuf>, run_root: PathBuf, allowed: Option<Vec<String>>) -> ServiceWorker {
        let (wake, received) = mpsc::sync_channel(1);
        let handle = thread::spawn(move || loop_worker(shared, received, root, identity_worker, run_root, allowed));
        ServiceWorker { wake, handle }
    }

    pub fn resume(&self) -> Result<(), String> {
        self.resume_from(|| crate::synthetic_rollout_root()
            .map(|fixture| fixture.or_else(crate::profile_rollout_root))
            .map_err(|_| "rollout-source-unavailable".into()))
    }

    fn resume_from(&self, resolve: impl FnOnce() -> Result<Option<PathBuf>, String>) -> Result<(), String> {
        let mut worker = self.worker.lock().expect("worker handle");
        if worker.is_some() { return Ok(()); }
        let (identity, run_root) = self.resume_source.clone().ok_or("collection-resume-unavailable")?;
        let root = resolve()?.and_then(validate_storage_root).ok_or("rollout-source-unavailable")?;
        {
            let mut state = self.shared.lock().expect("service state");
            if state.stopping { return Err("collection-resume-unavailable".into()); }
            state.enabled = true;
            state.indexing = true;
        }
        *worker = Some(Self::start_worker(self.shared.clone(), root, identity, run_root, None));
        Ok(())
    }

    pub fn collection_health(&self) -> Value {
        let state = self.shared.lock().expect("service state");
        let status = if !state.enabled || state.stopping {
            if self.resume_source.is_some() { "paused" } else { "unavailable" }
        } else if state.source_failed { "unavailable" }
        else if !state.source_open || state.indexing { "indexing" }
        else { "active" };
        json!({"enabled": state.enabled && !state.stopping, "state": status,
            "sourceOpen":state.source_open, "indexedCount":state.indexed_count, "candidateCount":state.candidate_count})
    }

    pub fn snapshot(&self, target: Option<&HostTarget>, binding_generation: u64) -> Value {
        let Some(host) = target else {
            return unknown("no-confirmed-codex-window", binding_generation);
        };
        let now = Instant::now();
        let mut inner = self.shared.lock().expect("service state");
        if !inner.enabled || inner.stopping {
            return unknown(if self.resume_source.is_some() || crate::rollouts_disabled() { "read-only-source-disabled" } else { "rollout-source-unavailable" }, binding_generation);
        }
        if let Some(slot) = inner.slots.get(&host.alias) {
            if binding_generation < slot.request.binding_generation {
                return unknown("binding-generation-moved", slot.request.binding_generation);
            }
        }
        let history = inner.history.clone();
        let indexing = inner.indexing || (!inner.source_open && !inner.source_failed);
        let candidate_wait_reason = inner.candidate_wait_reason;
        let source_failed = inner.source_failed;
        let slot = slot_for(&mut inner.slots, host, binding_generation, now);
        let mut view = if slot
            .updated
            .is_some_and(|at| now.duration_since(at) <= MAX_VIEW_AGE)
        {
            slot.view.clone()
        } else {
            unknown(if slot.request.pin.is_some() { "pin-verification-pending" }
                else if source_failed { "rollout-source-unavailable" }
                else if let Some(reason) = candidate_wait_reason { reason }
                else if indexing { "candidate-coverage-incomplete" }
                else { "identity-verification-pending" }, binding_generation)
        };
        if !self.evidence_mode {
            if let Some(id) = &slot.request.pin {
                let label = history.iter().find(|item| &item.id == id);
                view["pinTarget"] = json!({"id": id, "label": label.map(|item| &item.label), "preview": label.and_then(|item| item.preview.as_ref())});
            }
        }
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
        json!(&state.history[..state.history.len().min(SESSION_PAGE)])
    }

    pub fn search_sessions(&self, query: &str, offset: usize) -> Value {
        let (history, indexing) = {
            let state = self.shared.lock().expect("service state");
            (state.history.clone(), state.enabled && !state.source_failed && (!state.source_open || state.history_indexing))
        };
        let mut result = search_history(&history, query, offset);
        result["indexing"] = json!(indexing);
        result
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

    pub fn analytics_page(&self, route: &str, query: &Value) -> Result<Value, String> {
        let (data, version) = {
            let mut state = self.shared.lock().expect("service state");
            if !state.enabled {
                return Ok(json!({"unavailable":if self.resume_source.is_some() { "paused" } else { "unavailable" }}));
            }
            if state.source_failed { return Ok(json!({"unavailable":"unavailable"})); }
            state.analytics_seen = Some(Instant::now());
            (state.analytics.clone(), state.analytics_version)
        };
        self.signal();
        analytics_query::page_view(&data,route,query,version)
    }

    pub fn analytics_preview(&self, id: &str) -> Result<Value, String> {
        let canonical = parse_reference(id).filter(|canonical| canonical == id).ok_or("invalid-local-session")?;
        self.shared.lock().expect("service state").analytics["sessions"].as_array()
            .and_then(|sessions| sessions.iter().find(|session| session["threadId"] == canonical)).cloned()
            .ok_or_else(|| "local-session-not-found".to_owned())
    }

    pub fn pin_recent(&self, target: Option<&HostTarget>, id: &str) -> Result<(), String> {
        let canonical = parse_reference(id)
            .filter(|canonical| canonical == id)
            .ok_or_else(|| "invalid-local-session".to_owned())?;
        let known = self
            .shared
            .lock()
            .expect("service state")
            .history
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
        state.analytics = Arc::new(Value::Null);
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
        if let Some(worker) = self.worker.lock().expect("worker handle").as_ref() {
            let _ = worker.wake.try_send(());
        }
    }

    pub fn shutdown(&self) {
        self.shared.lock().expect("service state").stopping = true;
        let worker = self.worker.lock().expect("worker handle").take();
        if let Some(worker) = worker {
            let _ = worker.wake.try_send(());
            let _ = worker.handle.join();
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
        seen: Some(now),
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
    slot.seen = Some(now);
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

enum IdentityFailure {
    Timeout,
    Unavailable,
}

impl IdentityFailure {
    fn reason(self) -> &'static str {
        match self {
            Self::Timeout => "identity-probe-timeout",
            Self::Unavailable => "identity-worker-unavailable",
        }
    }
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

    fn request(&mut self, data: Value, timeout: Duration) -> Result<Value, IdentityFailure> {
        let mut line = serde_json::to_vec(&data).map_err(|_| IdentityFailure::Unavailable)?;
        if line.len() > MAX_PAYLOAD {
            return Err(IdentityFailure::Unavailable);
        }
        line.push(b'\n');
        self.requests.as_ref().ok_or(IdentityFailure::Unavailable)?
            .try_send(line).map_err(|_| IdentityFailure::Unavailable)?;
        self.replies.recv_timeout(timeout).map_err(|error| match error {
            RecvTimeoutError::Timeout => IdentityFailure::Timeout,
            RecvTimeoutError::Disconnected => IdentityFailure::Unavailable,
        })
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
    let mut windows = quota.windows;
    let mut available = false;
    for item in &mut windows {
        let sampled = item.sampled_at.as_deref();
        let fresh = item.used_percent.is_some() && quota_sample_current(sampled, item.resets_at, now);
        if !fresh {
            item.pace_delta_percent = None;
            item.estimated_exhaustion_at = None;
            item.projected_remaining_tokens = None;
        }
        available |= fresh;
    }
    let mut activity = json!(session.activity);
    activity["totals"] = session.activity.totals.viewer_json();
    let quota_state = if available { "observed" } else if windows.is_empty() { "unknown" } else { "stale" };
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
            "source": "rollout-account-snapshot", "sampledAt": quota.sampled_at,
            "windows": windows, "sourceStatus": quota_state,
            "accountScope": session.activity.account_scope, "planType": quota.plan_type, "sampleMillis":quota_ms
        },
        "activity": activity, "compactionRecords": session.compaction_records
    })
}

fn session_history(collector: &Collector) -> Vec<RecentSession> {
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
        .map(|snapshot| {
            RecentSession {
                id: snapshot.thread_id.clone(),
                label: snapshot.project_label().unwrap_or_else(|| snapshot.thread_id[..8].to_owned()),
                preview: snapshot.recent_preview.clone(),
                sampled_at: snapshot.activity.sampled_at.clone(),
            }
        })
        .collect()
}

fn search_history(history: &[RecentSession], query: &str, offset: usize) -> Value {
    let query = query.trim().chars().take(120).collect::<String>().to_lowercase();
    let mut items = history.iter().filter(|item| query.is_empty() || item.label.to_lowercase().contains(&query)
        || item.preview.as_deref().is_some_and(|preview| preview.to_lowercase().contains(&query))
        || item.id.starts_with(&query)).skip(offset).take(SESSION_PAGE + 1).collect::<Vec<_>>();
    let has_more = items.len() > SESSION_PAGE;
    items.truncate(SESSION_PAGE);
    json!({"items":items,"hasMore":has_more,"nextOffset":has_more.then(|| offset.saturating_add(SESSION_PAGE))})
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
            if state.quick_request.as_ref().is_some_and(|(alias, generation)|
                alias == &request.host.alias && *generation == request.binding_generation) {
                state.quick_request = None;
            }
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
    ).ok()?;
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
fn live_candidate_wait_reason(collector: &Collector) -> &'static str {
    if collector.active_seeding_pending() || collector.active_coverage_complete() {
        // The reader has more work queued, or the helper still has catalog batches to acknowledge.
        "candidate-coverage-incomplete"
    } else if !collector.scope_confirmed() {
        "rollout-source-unavailable"
    } else if collector.diagnostics().live_active_sessions == 0 {
        "no-local-session-records"
    } else {
        "candidate-record-unavailable"
    }
}

fn host_operation(request: &Request, op: &str) -> Value {
    let host = &request.host;
    json!({"op":op, "hwnd":format!("0x{:X}",host.hwnd), "pid":host.pid,
        "processStartFileTime":host.process_start_file_time.to_string(),
        "windowGeneration":host.window_generation, "bindingGeneration":request.binding_generation})
}

fn checked_reply(send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>, packet: Value, timeout: Duration) -> Result<Value, IdentityFailure> {
    let fields = ["op", "hwnd", "pid", "processStartFileTime", "windowGeneration", "bindingGeneration", "indexGeneration"];
    let scope: Vec<_> = fields.iter().filter_map(|key| packet.get(*key).map(|v| (*key, v.clone()))).collect();
    let response = send(packet, timeout)?;
    if !scope.iter().all(|(key, value)| response.get(*key) == Some(value)) {
        return Err(IdentityFailure::Unavailable);
    }
    Ok(response)
}

fn body_operation(request: &Request, index: u64) -> Value {
    let mut packet = host_operation(request, "probe");
    packet["indexGeneration"] = json!(index);
    packet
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

fn worker_wait(live: bool, collector: Option<&Collector>, helper_needs_active_batch: bool) -> Duration {
    // Only a fully readable catalog and an acknowledged batch guarantee progress
    // without waiting for a filesystem change or restarting the helper.
    if live && helper_needs_active_batch && collector.is_some_and(Collector::active_coverage_complete) {
        Duration::ZERO
    } else if live && collector.is_none_or(Collector::active_seeding_pending) {
        Duration::from_millis(30)
    } else {
        Duration::from_millis(160)
    }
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
    let mut navigation = navigation::Navigation::new(&root);
    let mut retry_worker_at = Instant::now();
    let mut catalog_revision = None;
    let mut analytics_revision = None;
    let mut last_analytics = None::<Instant>;
    let mut helper_needs_active_batch = false;
    loop {
        let wait = worker_wait(live, collector.as_ref(), std::mem::take(&mut helper_needs_active_batch));
        let _ = wake.recv_timeout(wait);
        let (refresh, statistics_epoch) = {
            let mut state = state.lock().expect("service state");
            if state.stopping {
                break;
            }
            state.expire_view_caches();
            let refresh = std::mem::take(&mut state.refresh_requested);
            if allowed.is_some() && !refresh && state.active_requests().is_empty() { continue; }
            (refresh, state.statistics_epoch)
        };
        if collector.is_none() {
            collector = open();
        }
        let Some(collector) = &mut collector else {
            state.lock().expect("service state").source_failed = true;
            let requests = state.lock().expect("service state").active_requests();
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
            state.lock().expect("service state").source_failed = true;
            let requests = state.lock().expect("service state").active_requests();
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
        {
            let mut current = state.lock().expect("service state");
            current.source_open = true;
            current.source_failed = false;
            current.indexing = collector.active_seeding_pending();
            current.history_indexing = collector.history_indexing();
            current.indexed_count = collector.diagnostics().indexed_sessions;
            current.candidate_count = collector.candidate_count();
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
        helper_needs_active_batch = matches!(indexed, Some((_, false)));
        let candidate_wait_reason = indexed.filter(|(_, ready)| !ready).map(|_| {
            if live { live_candidate_wait_reason(collector) } else { "candidate-coverage-incomplete" }
        });
        state.lock().expect("service state").candidate_wait_reason = candidate_wait_reason;
        if !automatic_index && !live {
            let ids = collector
                .sessions()
                .map(|session| session.thread_id.clone())
                .collect::<Vec<_>>();
            for id in ids {
                collector.take_messages(&id);
            }
        }
        // A window can change while the catalog is being refreshed. Sample the
        // latest requested generation, not the one seen at the start of the loop.
        let requests = state.lock().expect("service state").active_requests();
        navigation.retain(&requests);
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
                    .unwrap_or_else(|| unknown(if collector.history_indexing() { "pin-verification-pending" } else { "fixed-record-unavailable" }, generation))
            } else if !automatic_index {
                unknown("fingerprint-index-unavailable", generation)
            } else if let Some(reason) = candidate_wait_reason {
                if live && reason == "candidate-coverage-incomplete" {
                    if let Some(helper) = worker.as_mut() {
                        if navigation.prioritize(&request, collector, &mut |p,t| helper.request(p,t)).is_err() {
                            worker = None;
                        }
                    }
                }
                unknown(reason, generation)
            } else if worker.is_none() {
                unknown("identity-worker-unavailable", generation)
            } else {
                let reply = if let (Some(worker), Some((index, true))) = (worker.as_mut(), indexed) {
                    let began = Instant::now();
                    let mut send = |p,t| worker.request(p,t);
                    let reply = if live {
                        navigation.probe(&request, collector, index, &mut send)
                    } else {
                        checked_reply(&mut send, body_operation(&request, index), PROBE_TIMEOUT)
                    };
                    sample_ms = Some(began.elapsed().as_millis() as u64);
                    if allowed.is_some() {
                        record_probe(&state, &request, began, reply.as_ref().ok());
                    }
                    reply
                } else {
                    Err(IdentityFailure::Unavailable)
                };
                match reply {
                    Ok(reply) if reply["status"] == "bound" => {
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
                    Ok(reply) => {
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
                        let mut view = unknown(reason, generation);
                        if reason == "ambiguous" { view["candidateCount"] = reply["candidateCount"].clone(); }
                        view
                    }
                    Err(error) => {
                        if worker.take().is_some() {
                            if !live {
                                collector.replay_fingerprints();
                            }
                        }
                        unknown(error.reason(), generation)
                    }
                }
            };
            value["sampleMillis"] = json!(sample_ms);
            publish(&state, &request, value);
        }
        let revision = collector.catalog_revision();
        let changed = catalog_revision != Some(revision);
        if changed {
            let history = Arc::new(session_history(collector));
            state.lock().expect("service state").history = history;
            catalog_revision = Some(revision);
        }
        let needs_ledger = {
            let current = state.lock().expect("service state");
            current.ledger_seen.is_some() && (current.ledger.is_null() || changed)
        };
        if needs_ledger {
            let ledger = collector.ledger_snapshot();
            let mut current = state.lock().expect("service state");
            if current.statistics_epoch == statistics_epoch { current.ledger = ledger; }
        }
        let (want_analytics, missing_workbench) = {
            let state = state.lock().expect("service state");
            let needs = state.workbench_seen.iter()
                .filter(|(_, seen)| seen.elapsed() < WORKBENCH_CACHE_IDLE)
                .filter_map(|(id, _)| {
                    let revision = collector.session(id)?.generation;
                    state.workbench.get(id).is_none_or(|(cached, _)| *cached != revision)
                        .then(|| (id.clone(), revision))
                })
                .collect::<Vec<_>>();
            let want = state.analytics_seen.is_some_and(|seen| seen.elapsed() < ANALYTICS_CACHE_IDLE);
            if state.analytics.is_null() { analytics_revision = None; }
            (want, needs)
        };
        if want_analytics && analytics_revision != Some(revision)
            && last_analytics.is_none_or(|at| at.elapsed() >= Duration::from_millis(750))
        {
            let snapshot = collector.workbench_analytics();
            let mut current = state.lock().expect("service state");
            if current.statistics_epoch == statistics_epoch
                && current.analytics_seen.is_some_and(|seen| seen.elapsed() < ANALYTICS_CACHE_IDLE)
            {
                current.analytics = Arc::new(snapshot);
                current.analytics_version = current.analytics_version.wrapping_add(1);
                analytics_revision = Some(revision);
                last_analytics = Some(Instant::now());
            }
        }
        for (id, revision) in missing_workbench {
            if let Some(view) = collector.workbench_snapshot(&id) {
                let mut current = state.lock().expect("service state");
                if current.statistics_epoch == statistics_epoch
                    && current.workbench_seen.get(&id).is_some_and(|seen| seen.elapsed() < WORKBENCH_CACHE_IDLE)
                {
                    current.workbench.insert(id, (revision, view));
                }
            }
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
    fn live_index_wait_distinguishes_pending_empty_and_unreadable_sources() {
        let runtime = crate::runtime_root();
        let root = runtime.join(format!("fixture-index-wait-{}-{}", std::process::id(), unix_millis()));
        crate::no_reparse(&root).unwrap();
        std::fs::create_dir(&root).unwrap();
        let mut collector = Collector::open_live(root.clone()).unwrap();
        let starting = live_candidate_wait_reason(&collector);
        collector.refresh().unwrap();
        let missing_source = live_candidate_wait_reason(&collector);

        let sessions = root.join("sessions");
        std::fs::create_dir(&sessions).unwrap();
        collector.rescan_next_refresh();
        collector.refresh().unwrap();
        let empty = live_candidate_wait_reason(&collector);

        let id = "11111111-1111-4111-8111-111111111111";
        let file = sessions.join(format!("rollout-2026-01-01T00-00-00-{id}.jsonl"));
        let metadata = format!("{}\n", json!({"type":"session_meta","payload":{"id":id}}));
        std::fs::write(&file, format!("{metadata}invalid-json\n")).unwrap();
        collector.rescan_next_refresh();
        collector.refresh().unwrap();
        let unreadable = live_candidate_wait_reason(&collector);
        assert!(!worker_wait(true, Some(&collector), true).is_zero(), "unreadable sources must not busy-loop");
        drop(collector);
        std::fs::write(&file, metadata).unwrap();
        let mut collector = Collector::open_live(root.clone()).unwrap();
        collector.refresh().unwrap();
        let waiting_for_helper = live_candidate_wait_reason(&collector);
        assert_eq!(worker_wait(true, Some(&collector), true), Duration::ZERO, "the next prepared active batch must run immediately");
        assert!(!worker_wait(true, Some(&collector), false).is_zero(), "acknowledged or unavailable helpers wait for new work");
        drop(collector);
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(sessions).unwrap();
        std::fs::remove_dir(root).unwrap();
        assert_eq!(starting, "candidate-coverage-incomplete");
        assert_eq!(missing_source, "rollout-source-unavailable");
        assert_eq!(empty, "no-local-session-records");
        assert_eq!(unreadable, "candidate-record-unavailable");
        assert_eq!(waiting_for_helper, "candidate-coverage-incomplete");
    }

    #[test]
    fn switching_generations_reports_the_current_coverage_blocker_without_old_usage() {
        let service = Services::new(None, None, crate::runtime_root());
        let host = target();
        {
            let mut state = service.shared.lock().unwrap();
            state.enabled = true;
            state.source_open = true;
            state.candidate_wait_reason = Some("candidate-record-unavailable");
            let slot = slot_for(&mut state.slots, &host, 1, Instant::now());
            slot.view = json!({"status":"bound","usage":{"contextTokens":7}});
            slot.updated = Some(Instant::now());
        }
        let next = service.snapshot(Some(&host), 2);
        assert_eq!(next["reason"], "candidate-record-unavailable");
        assert_eq!(next["bindingGeneration"], 2);
        assert!(next["usage"].is_null());
    }

    #[test]
    fn foreground_switch_starts_the_new_generation_before_the_first_webview_poll() {
        let service = Services::new(None, None, crate::runtime_root());
        let first = target();
        let second = HostTarget { alias: "B".into(), hwnd: 8, ..first.clone() };
        let old_request = {
            let mut state = service.shared.lock().unwrap();
            state.enabled = true;
            slot_for(&mut state.slots, &first, 1, Instant::now()).request.clone()
        };
        service.window_changed("A", None, 2);
        service.window_changed("B", Some(&second), 3);
        publish(&service.shared, &old_request, json!({"status":"bound","usage":{"contextTokens":7}}));
        let (published_old, prepared) = {
            let state = service.shared.lock().unwrap();
            (state.slots["A"].updated.is_some(), state.slots.get("B")
                .map(|slot| (slot.request.binding_generation, slot.view["usage"].is_null())))
        };
        assert!(!published_old, "a background probe was published after switching");
        assert_eq!(prepared, Some((3, true)), "foreground still waiting for the WebView");
        service.snapshot(Some(&first), 1);
        let pending = service.shared.lock().unwrap().active_requests();
        assert_eq!(pending.len(), 1, "a late WebView poll must not reactivate the background window");
        assert_eq!(pending[0].host.hwnd, second.hwnd);
        let replacement = HostTarget { hwnd: 9, window_generation: 2, ..second.clone() };
        service.window_changed("B", Some(&replacement), 4);
        let late = service.snapshot(Some(&second), 3);
        assert_eq!(late["bindingGeneration"], 4);
        assert!(late["usage"].is_null());
        let pending = service.shared.lock().unwrap().active_requests();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].host.hwnd, replacement.hwnd);
    }

    #[test]
    fn quick_match_prioritizes_only_the_current_window_and_rejects_stale_clicks() {
        let service = Services::new(None, None, crate::runtime_root());
        let first = target();
        let second = HostTarget { alias: "B".into(), hwnd: 8, ..first.clone() };
        assert!(service.quick_match(&second, 7).is_err());
        service.shared.lock().unwrap().enabled = true;
        service.window_changed("A", Some(&first), 3);
        service.window_changed("B", Some(&second), 7);
        let previous = service.shared.lock().unwrap().slots["B"].request.clone();
        assert_eq!(service.quick_match(&second, 7), Ok(8));
        assert_eq!(service.quick_match(&second, 8), Ok(8), "two surfaces share an in-flight request");
        assert!(service.quick_match(&second, 7).is_err());
        publish(&service.shared, &previous, json!({"status":"bound","usage":123}));
        {
            let state = service.shared.lock().unwrap();
            assert_eq!(state.active_requests()[0].host.hwnd, second.hwnd);
            assert!(state.slots["B"].view["usage"].is_null());
            assert_eq!(state.slots["A"].request.binding_generation, 3);
            assert!(!state.refresh_requested, "a single window must not request a full rescan");
        }
        service.shared.lock().unwrap().slots.get_mut("B").unwrap().request.pin = Some("fixed".into());
        assert!(service.quick_match(&second, 8).is_err());
    }

    #[test]
    fn previous_generation_cannot_publish() {
        let state = Mutex::new(ServiceState { enabled: true, ..ServiceState::default() });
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
            Arc::make_mut(&mut state.history).push(RecentSession { id:"fixture".into(),label:"fixture".into(),preview:None,sampled_at:None });
            state.ledger = json!({"tokens":15});
            state.analytics = Arc::new(json!({"days":[1,2]}));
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
        assert_eq!(state.history[0].id,"fixture");
    }

    #[test]
    fn idle_worker_releases_view_snapshots_without_another_request() {
        let service = Services::new(None, None, crate::runtime_root());
        let analytics = Arc::new(json!({"speed":[1, 2, 3]}));
        let now = Instant::now();
        let expired = now - Duration::from_secs(10);
        {
            let mut state = service.shared.lock().unwrap();
            state.analytics = analytics.clone();
            state.analytics_seen = Some(expired);
            state.workbench.insert("closed".into(), (4, json!({"samples":12})));
            state.workbench.insert("open".into(), (4, json!({"samples":7})));
            state.workbench_seen.insert("closed".into(), expired);
            state.workbench_seen.insert("open".into(), now);
            state.ledger = json!({"tokens":15});
        }
        *service.worker.lock().unwrap() = Some(Services::start_worker(
            service.shared.clone(), PathBuf::new(), None, PathBuf::new(), Some(Vec::new()),
        ));
        service.signal();
        let deadline = now + Duration::from_secs(2);
        while !service.shared.lock().unwrap().analytics.is_null() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let (released, closed, open_samples, ledger_tokens) = {
            let state = service.shared.lock().unwrap();
            (state.analytics.is_null(), state.workbench.contains_key("closed"),
             state.workbench.get("open").and_then(|(_, view)| view["samples"].as_u64()),
             state.ledger["tokens"].as_u64())
        };
        assert!(released, "idle analytics snapshot was retained");
        assert_eq!(Arc::strong_count(&analytics), 1);
        assert!(!closed);
        assert_eq!(open_samples, Some(7));
        assert_eq!(ledger_tokens, Some(15));
    }

    #[test]
    fn search_finds_entries_outside_recent_index_and_pages_without_leaking_the_list() {
        let service = Services::new(None, None, crate::runtime_root());
        let history = (0..72).map(|index| RecentSession {
            id: format!("11111111-1111-4111-8111-{index:012}"),
            label: "同名项目".into(),
            preview: (index == 65).then(|| "older fixture request".into()),
            sampled_at: None,
        }).collect::<Vec<_>>();
        service.shared.lock().unwrap().history = Arc::new(history);
        let recent = service.recent_sessions();
        assert_eq!(recent.as_array().unwrap().len(), 30);
        let found = service.search_sessions("Older Fixture", 0);
        assert_eq!(found["items"].as_array().unwrap().len(), 1);
        assert_eq!(found["items"][0]["id"], "11111111-1111-4111-8111-000000000065");
        assert_eq!(service.search_sessions("", 30)["nextOffset"], 60);
        assert_eq!(service.search_sessions("", 60)["items"].as_array().unwrap().len(), 12);
    }

    #[test]
    fn explicit_resume_opens_only_the_authorized_source_after_pause() {
        let runtime = crate::runtime_root();
        let folder = runtime.join(format!("fixture-resume-{}-{}", std::process::id(), unix_millis()));
        crate::no_reparse(&folder).unwrap();
        std::fs::create_dir(&folder).unwrap();
        let service = Services {
            shared: Arc::new(Mutex::new(ServiceState::default())),
            worker: Mutex::new(None),
            resume_source: Some((None, runtime.to_owned())),
            evidence_mode: false,
        };
        assert_eq!(service.collection_health()["state"], "paused");
        assert!(service.resume_from(|| Ok(Some(folder.clone()))).is_ok());
        let deadline = Instant::now() + Duration::from_secs(3);
        while service.collection_health()["sourceOpen"] != true && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        let health = service.collection_health();
        let built_before_open = !service.shared.lock().unwrap().ledger.is_null();
        service.ledger_snapshot();
        let deadline = Instant::now() + Duration::from_secs(2);
        while service.shared.lock().unwrap().ledger.is_null() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let built_after_open = !service.shared.lock().unwrap().ledger.is_null();
        service.shutdown();
        assert_eq!(folder.parent(), Some(runtime));
        std::fs::remove_dir(folder).unwrap();
        assert_eq!(health["enabled"], true);
        assert_eq!(health["sourceOpen"], true);
        assert!(!built_before_open, "an unopened ledger consumed a foreground collection cycle");
        assert!(built_after_open, "the first request must wake the ledger builder");
        let restricted = Services::new(None, None, runtime);
        assert_eq!(restricted.resume_from(|| panic!("a restricted process cannot resolve a source")), Err("collection-resume-unavailable".into()));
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
