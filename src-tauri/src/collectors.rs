#[path = "collectors/activity.rs"]
mod activity;
#[path = "collectors/platform.rs"]
mod platform;
#[path = "collectors/session_titles.rs"]
mod session_titles;
#[path = "collectors/workbench.rs"]
mod workbench;
#[cfg(test)]
#[path = "collectors/tests.rs"]
mod tests;

use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

pub(crate) use activity::unix_seconds;
pub(crate) use session_titles::SessionTitles;
use serde::Serialize;
use serde_json::Value;

const LINE_BUDGET: usize = 1024 * 1024;
const PASS_BUDGET: u64 = 4 * 1024 * 1024;
const FILES_PER_REFRESH: usize = 16;
const FINGERPRINT_BUDGET: usize = 256 * 1024;
// Keep collector batches within the identity protocol's per-thread limits.
const MAX_FINGERPRINT_MESSAGE_UNITS: usize = 128 * 1024;
const MAX_FINGERPRINT_BATCH_MESSAGES: usize = 2048;
const RECONCILE_INTERVAL: Duration = Duration::from_secs(2);
const LIVE_ACTIVE_SESSIONS: usize = 50;
const LIVE_RECENT_TURNS: u64 = 8;
const LIVE_WINDOW_BYTES: usize = 32 * 1024;
const LIVE_FIRST_BYTES: usize = 6 * 1024;
const LIVE_EXCERPT_BYTES: usize = 5 * 1024;
const LIVE_MAX_MESSAGES: usize = 128;
const CANDIDATE_ROWS: usize = 98;
const CANDIDATE_BYTES: usize = 48 * 1024;
const CANDIDATE_IO: usize = 1024 * 1024;

struct MessageLocation {
    offset: u64,
    bytes: usize,
    turn: u64,
    hash: u64,
}

fn visible_message(payload: &Value, live: bool) -> Option<(&str, Vec<&str>)> {
    let role = payload["role"].as_str()?;
    if !matches!(role, "user" | "assistant") { return None }
    let phase = payload["phase"].as_str();
    if !(matches!(phase, None | Some("final_answer")) || (live && role == "assistant" && phase == Some("commentary"))) {
        return None;
    }
    let expected = if role == "user" { "input_text" } else { "output_text" };
    let parts = payload["content"].as_array().into_iter().flatten()
        .filter(|part| part["type"].as_str() == Some(expected))
        .filter_map(|part| part["text"].as_str()).collect();
    Some((role, parts))
}


pub(crate) fn quota_sample_current(sample: Option<&str>, reset: Option<u64>, now: u64) -> bool {
    sample.and_then(unix_seconds).is_some_and(|seconds| seconds <= now && now - seconds <= 900)
        && reset.is_some_and(|at| at > now)
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub window_minutes: Option<u64>,
    pub used_percent: Option<f64>,
    pub resets_at: Option<u64>,
    pub sampled_at: Option<String>,
    pub pool: Option<String>,
    pub cycle: Option<&'static str>,
    pub pace_delta_percent: Option<f64>,
    pub estimated_exhaustion_at: Option<u64>,
    pub projected_remaining_tokens: Option<u64>,
}

impl QuotaSnapshot {
    fn enrich(&mut self, previous: Option<&Self>, account_known: bool) {
        let Some(window) = self.window_minutes else {
            return;
        };
        self.cycle = match window {
            10_080 => Some("week"),
            1..=10_079 => Some("short"),
            _ => None,
        };
        let (Some(used), Some(reset), Some(observed)) = (
            self.used_percent,
            self.resets_at,
            self.sampled_at.as_deref().and_then(activity::unix_seconds),
        ) else {
            return;
        };
        let Some(span) = window.checked_mul(60) else {
            return;
        };
        let Some(start) = reset.checked_sub(span) else {
            return;
        };
        if observed < start || observed >= reset {
            return;
        }
        self.pace_delta_percent = Some(used - 100.0 * (observed - start) as f64 / span as f64);
        let Some(last) = previous.filter(|last| {
            account_known
                && self.pool.is_some()
                && last.pool == self.pool
                && last.resets_at == self.resets_at
                && last.window_minutes == self.window_minutes
        }) else {
            return;
        };
        let (Some(used_before), Some(observed_before)) = (
            last.used_percent,
            last.sampled_at.as_deref().and_then(activity::unix_seconds),
        ) else {
            return;
        };
        if observed_before < start
            || observed.saturating_sub(observed_before) < 60
            || used <= used_before
        {
            return;
        }
        let until =
            ((100.0 - used) * (observed - observed_before) as f64 / (used - used_before)).ceil();
        if until.is_finite() && until >= 0.0 && (until as u64) < reset - observed {
            self.estimated_exhaustion_at = Some(observed + until as u64);
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct CompletedMessage {
    pub turn: u64,
    pub role: String,
    pub text: String,
    pub completed: bool,
}

#[derive(Clone, Debug, Default)]
pub struct AssistantCompletion {
    pub count: u64,
    pub source_at: Option<String>,
    pub observed_unix_ms: u64,
    pub live_check_reply: bool,
}

const LIVE_CHECK_PROMPT: &str = "仅回复 CCV-LIVE-CHECK，不使用工具、不读写文件";
const LIVE_CHECK_REPLY: &str = "CCV-LIVE-CHECK";

pub fn unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub thread_id: String,
    pub context_tokens: Option<u64>,
    pub context_window: Option<u64>,
    pub input_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub sampled_at: Option<String>,
    pub quota: Vec<QuotaSnapshot>,
    pub quota_sampled_at: Option<String>,
    pub quota_plan_type: Option<String>,
    pub activity: activity::Activity,
    #[serde(skip_serializing)]
    workbench: workbench::Workbench,
    #[serde(skip_serializing)]
    pub recent_preview: Option<String>,
    #[serde(skip_serializing)]
    pub messages: Vec<CompletedMessage>,
    #[serde(skip_serializing)]
    pub assistant_completion: AssistantCompletion,
    pub request_count: u64,
    pub compaction_records: u64,
    pub generation: u64,
    pub fingerprint_epoch: u64,
}

pub struct QuotaReadings<'a> {
    pub windows: Vec<QuotaSnapshot>,
    pub sampled_at: Option<&'a str>,
    pub plan_type: Option<&'a str>,
}

impl SessionSnapshot {
    pub fn project_label(&self) -> Option<String> {
        self.activity.cwd.as_deref().and_then(|cwd| Path::new(cwd).file_name())
            .and_then(|name| name.to_str()).and_then(activity::recent_preview)
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub watched_roots: usize,
    pub native_notifications: u64,
    pub relevant_notifications: u64,
    pub overflows: u64,
    pub reconciliations: u64,
    pub ambiguous_ids: usize,
    pub indexed_sessions: usize,
    pub incomplete_sessions: usize,
    pub restricted_scope: bool,
    pub live_active_sessions: usize,
    pub live_active_incomplete: usize,
    pub live_active_invalid: usize,
    pub live_large_non_body_skipped: u64,
    pub live_large_unclassified: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
}

impl Stamp {
    fn from_metadata(metadata: &fs::Metadata) -> Self {
        Self {
            size: metadata.len(),
            modified: metadata.modified().ok(),
        }
    }
}

#[derive(PartialEq, Eq)]
struct FileRevision {
    key: (u32, u64),
    len: u64,
    written: i64,
    changed: i64,
}

impl FileRevision {
    fn from_file(file: &File) -> io::Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
            BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO,
        };
        let handle = file.as_raw_handle();
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let mut basic = FILE_BASIC_INFO::default();
        // Both queries inspect this already verified, read-only handle.
        let ok = unsafe {
            GetFileInformationByHandle(handle, &mut info) != 0
                && GetFileInformationByHandleEx(
                    handle,
                    FileBasicInfo,
                    (&mut basic as *mut FILE_BASIC_INFO).cast(),
                    size_of::<FILE_BASIC_INFO>() as u32,
                ) != 0
        };
        if !ok {
            return Err(io::Error::last_os_error());
        }
        let len = u64::from(info.nFileSizeHigh) << 32 | u64::from(info.nFileSizeLow);
        if info.nNumberOfLinks != 1 {
            return Err(platform::invalid("file has multiple links"));
        }
        let file_id = u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow);
        Ok(Self {
            key: (info.dwVolumeSerialNumber, file_id),
            len,
            written: basic.LastWriteTime,
            changed: basic.ChangeTime,
        })
    }
}

struct Candidate {
    path: PathBuf,
    stamp: Stamp,
}

struct Tail {
    path: PathBuf,
    key: (u32, u64),
    offset: u64,
    oversized_resume: Option<(u64, OversizedRecord)>,
    anchor: Vec<u8>,
    stamp: Stamp,
    snapshot: SessionSnapshot,
    turn: u64,
    synthetic_turn_pending: bool,
    live_check_prompt_turn: Option<u64>,
    request_ids: BTreeSet<String>,
    event_ids: BTreeSet<String>,
    fingerprint_bytes: usize,
    invalid_lines: u64,
    fingerprint_incomplete: bool,
    live: bool,
    first_turn: Option<u64>,
    candidate_rows: VecDeque<MessageLocation>,
    candidate_revision: Option<FileRevision>,
    header_bytes: usize,
    row_hasher: std::hash::RandomState,
    skipped_non_body: u64,
    unclassified_large: u64,
}

impl Tail {
    fn new(path: PathBuf, id: &str, key: (u32, u64), stamp: Stamp, live: bool) -> Self {
        Self {
            path,
            key,
            offset: 0,
            oversized_resume: None,
            anchor: Vec::new(),
            stamp,
            snapshot: SessionSnapshot {
                thread_id: id.to_owned(),
                ..SessionSnapshot::default()
            },
            turn: 0,
            synthetic_turn_pending: false,
            live_check_prompt_turn: None,
            request_ids: BTreeSet::new(),
            event_ids: BTreeSet::new(),
            fingerprint_bytes: 0,
            invalid_lines: 0,
            fingerprint_incomplete: false,
            live,
            first_turn: None,
            candidate_rows: VecDeque::new(),
            candidate_revision: None,
            header_bytes: 0,
            row_hasher: Default::default(),
            skipped_non_body: 0,
            unclassified_large: 0,
        }
    }

    fn retain_live_message(&mut self, role: &str, parts: &[&str], size: usize) {
        let first = *self.first_turn.get_or_insert(self.turn);
        let old_turn = self.turn.saturating_sub(LIVE_RECENT_TURNS - 1);
        let messages = &mut self.snapshot.messages;
        messages.retain(|message| message.turn == first || message.turn >= old_turn);
        let limit = if self.turn == first { LIVE_FIRST_BYTES / 2 } else { 3 * LIVE_EXCERPT_BYTES };
        let text = parts.join("\n");
        // Keep readings from the beginning, middle and end separate. Concatenating
        // them would invent text at the boundaries of the omitted paragraphs.
        let ranges = if size <= limit {
            vec![text.as_str()]
        } else {
            let width = limit / 3;
            [0, (size - width) / 2, size - width].into_iter().map(|start|
                &text[text.ceil_char_boundary(start)..text.floor_char_boundary(start + width)]).collect()
        };
        if self.turn == first {
            // Reserve space for both people. An opening prompt or progress note
            // must not prevent a later reply in the same turn from being indexed.
            let same_role = |m: &CompletedMessage| m.turn == first && m.role == role;
            let held: usize = messages.iter().filter(|m| same_role(m)).map(|m| m.text.len()).sum();
            let added: usize = ranges.iter().map(|part| part.len()).sum();
            let mut reclaim = (held + added).saturating_sub(limit);
            messages.retain(|m| {
                if reclaim == 0 || !same_role(m) { return true; }
                reclaim = reclaim.saturating_sub(m.text.len());
                false
            });
        }
        messages.extend(ranges.into_iter().map(|part| CompletedMessage {
            turn: self.turn, role: role.to_owned(), text: part.to_owned(), completed: true,
        }));
        let mut bytes: usize = messages.iter().map(|m| m.text.len()).sum();
        while messages.len() > LIVE_MAX_MESSAGES || bytes > LIVE_WINDOW_BYTES {
            let remove = messages.iter().position(|m| m.turn != first).unwrap_or(0);
            bytes -= messages.remove(remove).text.len();
        }
        self.snapshot.fingerprint_epoch = 0;
    }

    fn verify_position(&self, file: &mut File, key: (u32, u64), stamp: Stamp) -> io::Result<bool> {
        let size = stamp.size;
        if key != self.key
            || size < self.offset
            || size < self.stamp.size
            || (size == self.stamp.size && stamp.modified != self.stamp.modified)
            || self.oversized_resume.as_ref().is_some_and(|(resume, _)| size < *resume)
        {
            return Ok(false);
        }
        if self.anchor.is_empty() {
            return Ok(true);
        }
        file.seek(SeekFrom::Start(self.offset - self.anchor.len() as u64))?;
        let mut retained = vec![0; self.anchor.len()];
        file.read_exact(&mut retained)?;
        Ok(retained == self.anchor)
    }

    fn apply(&mut self, entry: &Value, fingerprints_allowed: bool, line: Option<&[u8]>) -> bool {
        let payload = &entry["payload"];
        let Some(kind) = entry["type"].as_str() else {
            return true;
        };
        if let Some(thread) = payload["thread_id"].as_str() {
            if !thread.eq_ignore_ascii_case(&self.snapshot.thread_id) {
                self.invalid_lines += 1;
                return true;
            }
        }
        let stamp = activity::source_timestamp(&entry["timestamp"]);
        self.snapshot.activity.observe(stamp);
        match (kind, payload["type"].as_str()) {
            ("event_msg", Some("task_started" | "turn_started")) => {
                self.turn = self.turn.saturating_add(1);
                self.synthetic_turn_pending = true;
                self.snapshot.activity.started(payload, stamp);
            }
            ("event_msg", Some("task_complete" | "turn_completed")) => {
                self.snapshot.activity.finished(payload, stamp, "succeeded")
            }
            ("event_msg", Some("task_failed" | "turn_failed")) => {
                self.snapshot.activity.finished(payload, stamp, "failed")
            }
            ("event_msg", Some("task_aborted" | "turn_aborted")) => {
                self.snapshot.activity.finished(payload, stamp, "aborted")
            }
            ("event_msg", Some("user_message")) if self.snapshot.recent_preview.is_none() => {
                self.snapshot.recent_preview = payload["message"].as_str().and_then(activity::recent_preview);
            }
            ("turn_context", _) => self.snapshot.activity.turn_context(payload, stamp),
            ("response_item", Some("message")) => {
                let accepted = self.message(payload, entry["timestamp"].as_str(), fingerprints_allowed, line);
                if accepted { self.snapshot.workbench.observed(entry, self.turn, stamp); }
                return accepted;
            }
            ("event_msg", Some("token_count")) => {
                self.snapshot.activity.token_counter(payload, stamp);
                self.token_count(entry);
            }
            ("token_usage_record", _) if payload["thread_id"].is_string() => {
                let request = activity::identifier(&payload["response_id"])
                    .or_else(|| activity::identifier(&payload["request_id"]));
                self.snapshot.activity.observed_request_progress(payload, request, stamp);
                if request.is_none_or(|id| self.request_ids.insert(id.to_owned())) {
                    self.snapshot.request_count += 1;
                    self.snapshot.activity.request(payload, request, stamp);
                }
            }
            ("compacted", _) | ("event_msg", Some("context_compacted")) => {
                if payload["id"]
                    .as_str()
                    .is_none_or(|id| self.event_ids.insert(id.to_owned()))
                {
                    self.snapshot.compaction_records += 1;
                    self.snapshot
                        .activity
                        .change("compacted", stamp, None, None, None);
                }
            }
            ("event_msg", Some("item_completed"))
                if matches!(
                    payload["item"]["type"].as_str(),
                    Some("context_compaction" | "contextCompaction" | "ContextCompaction")
                ) =>
            {
                if payload["item"]["id"]
                    .as_str()
                    .is_none_or(|id| self.event_ids.insert(id.to_owned()))
                {
                    self.snapshot.compaction_records += 1;
                    self.snapshot
                        .activity
                        .change("compacted", stamp, None, None, None);
                }
            }
            ("event_msg", Some("context_trimmed" | "context_truncated")) => {
                self.snapshot
                    .activity
                    .change("trimmed", stamp, None, None, None);
            }
            ("event_msg", Some("context_injected")) => {
                self.snapshot
                    .activity
                    .change("injected", stamp, None, None, None);
            }
            _ => {}
        }
        self.snapshot.workbench.observed(entry, self.turn, stamp);
        true
    }

    fn message(
        &mut self,
        payload: &Value,
        timestamp: Option<&str>,
        fingerprints_allowed: bool,
        line: Option<&[u8]>,
    ) -> bool {
        let Some((role, parts)) = visible_message(payload, self.live) else { return true };
        if role == "user" && self.snapshot.recent_preview.is_none() {
            self.snapshot.recent_preview = parts.iter().find_map(|text| activity::recent_preview(text));
        }
        let separators = parts.len().saturating_sub(1);
        let size = parts.iter().map(|part| part.len()).sum::<usize>() + separators;
        let exceeds_message_limit = size > FINGERPRINT_BUDGET
            || (size > MAX_FINGERPRINT_MESSAGE_UNITS
                && parts
                    .iter()
                    .map(|part| part.encode_utf16().count())
                    .sum::<usize>()
                    + separators
                    > MAX_FINGERPRINT_MESSAGE_UNITS);
        if !self.live && size > 0
            && !exceeds_message_limit
            && (!fingerprints_allowed
                || self.fingerprint_bytes.saturating_add(size) > FINGERPRINT_BUDGET
                || self.snapshot.messages.len() >= MAX_FINGERPRINT_BATCH_MESSAGES)
        {
            // Retain the line in the file until the pending batch is handed off.
            return false;
        }
        if role == "user" {
            if !self.synthetic_turn_pending {
                self.turn = self.turn.saturating_add(1);
            }
            self.synthetic_turn_pending = false;
            self.live_check_prompt_turn =
                (parts.as_slice() == [LIVE_CHECK_PROMPT]).then_some(self.turn);
        }
        if size > 0 && role == "assistant" && payload["phase"].as_str() == Some("final_answer") {
            let stamp = timestamp.filter(|stamp| valid_timestamp(stamp));
            let completion = &mut self.snapshot.assistant_completion;
            if is_current(completion.source_at.as_deref(), stamp) {
                completion.count += 1;
                completion.source_at = stamp.map(str::to_owned);
                completion.observed_unix_ms = unix_millis();
                completion.live_check_reply = self.live_check_prompt_turn.take() == Some(self.turn)
                    && matches!(parts.as_slice(), [text] if text.trim() == LIVE_CHECK_REPLY);
            }
        }
        if self.live && size > 0 {
            self.retain_live_message(role, &parts, size);
            if let Some(bytes) = line.filter(|line| line.len() < CANDIDATE_IO) {
                use std::hash::BuildHasher;
                if self.candidate_rows.len() == CANDIDATE_ROWS {
                    self.candidate_rows.remove(2); // Preserve the two opening messages.
                }
                self.candidate_rows.push_back(MessageLocation {
                    offset: self.offset, bytes: bytes.len(), turn: self.turn,
                    hash: self.row_hasher.hash_one(bytes),
                });
            }
        } else if exceeds_message_limit {
            self.fingerprint_incomplete = true;
        } else if size > 0 {
            self.fingerprint_bytes += size;
            self.snapshot.messages.push(CompletedMessage {
                turn: self.turn,
                role: role.to_owned(),
                text: parts.join("\n"),
                completed: true,
            });
        }
        true
    }

    fn token_count(&mut self, entry: &Value) {
        let payload = &entry["payload"];
        let timestamp = entry["timestamp"]
            .as_str()
            .filter(|stamp| valid_timestamp(stamp));
        let usage = &payload["info"];
        let last = usage["last_token_usage"]["total_tokens"].as_u64();
        // Source timestamps are only compared within this independently verified thread.
        if last.is_some() && is_current(self.snapshot.sampled_at.as_deref(), timestamp) {
            if let Some((previous, recent)) = self.snapshot.context_tokens.zip(last) {
                let drop = previous.saturating_sub(recent);
                if drop >= 512 && drop >= previous / 10 {
                    self.snapshot.activity.change(
                        "context-decrease",
                        timestamp,
                        None,
                        None,
                        Some(drop),
                    );
                }
            }
            self.snapshot.context_tokens = last;
            self.snapshot.context_window =
                usage["model_context_window"].as_u64().filter(|n| *n != 0);
            self.snapshot.input_tokens = usage["last_token_usage"]["input_tokens"].as_u64();
            self.snapshot.cached_input_tokens =
                usage["last_token_usage"]["cached_input_tokens"].as_u64();
            self.snapshot.output_tokens = usage["last_token_usage"]["output_tokens"].as_u64();
            self.snapshot.total_tokens = usage["total_token_usage"]["total_tokens"].as_u64();
            self.snapshot.sampled_at = timestamp.map(str::to_owned);
            self.snapshot.workbench.point(self.turn, payload, timestamp, last.unwrap_or_default(), self.snapshot.context_window,
                self.snapshot.total_tokens, self.snapshot.input_tokens, self.snapshot.output_tokens, self.snapshot.compaction_records);
        }
        let rate_limits = &payload["rate_limits"];
        let quota: Vec<_> = ["primary", "secondary"]
            .into_iter()
            .filter_map(|period| {
                let record = &rate_limits[period];
                let mut snapshot = QuotaSnapshot {
                    window_minutes: record["window_minutes"].as_u64().filter(|n| *n > 0),
                    used_percent: record["used_percent"]
                        .as_f64()
                        .filter(|n| (0.0..=100.0).contains(n)),
                    resets_at: record["resets_at"].as_u64(),
                    sampled_at: timestamp.map(str::to_owned),
                    pool: activity::identifier(&rate_limits["limit_id"]).map(str::to_owned),
                    projected_remaining_tokens: record["remaining_tokens"].as_u64(),
                    ..QuotaSnapshot::default()
                };
                let previous = self.snapshot.quota.iter().find(|previous| {
                    previous.window_minutes == snapshot.window_minutes
                        && previous.pool == snapshot.pool
                        && previous.resets_at == snapshot.resets_at
                });
                snapshot.enrich(previous, self.snapshot.activity.account_scope == "account");
                (snapshot.window_minutes.is_some()
                    || snapshot.used_percent.is_some()
                    || snapshot.resets_at.is_some())
                .then_some(snapshot)
            })
            .collect();
        let Some(first) = quota.first() else { return };
        let pool = first.pool.clone();
        let previous = self.snapshot.quota.iter().find(|row| row.pool == pool);
        if !is_current(previous.and_then(|row| row.sampled_at.as_deref()), timestamp) {
            return;
        }
        let mut merged = quota;
        merged.extend(self.snapshot.quota.drain(..).filter(|prior| prior.pool != pool));
        merged.truncate(32);
        self.snapshot.quota = merged;
        if is_current(self.snapshot.quota_sampled_at.as_deref(), timestamp) {
            self.snapshot.quota_sampled_at = timestamp.map(str::to_owned);
            self.snapshot.quota_plan_type =
                activity::identifier(&rate_limits["plan_type"]).map(str::to_owned);
        }
    }

    fn ready(&self) -> bool {
        self.offset == self.stamp.size && self.invalid_lines == 0 && !self.fingerprint_incomplete
    }

    fn verify_candidate_header(&self, file: &mut File) -> io::Result<()> {
        #[derive(serde::Deserialize)]
        struct Header { #[serde(rename = "type")] kind: String, payload: HeaderPayload }
        #[derive(serde::Deserialize)]
        struct HeaderPayload { id: String }
        file.seek(SeekFrom::Start(0))?;
        let mut bytes = vec![0; self.header_bytes];
        file.read_exact(&mut bytes)?;
        let parsed: Header = serde_json::from_slice(&bytes)
            .map_err(|_| platform::invalid("invalid candidate metadata"))?;
        if parsed.kind != "session_meta" || parsed.payload.id.len() != 36 ||
            !parsed.payload.id.eq_ignore_ascii_case(&self.snapshot.thread_id) || !bytes.ends_with(b"\n") {
            return Err(platform::invalid("candidate metadata mismatch"));
        }
        Ok(())
    }

    fn read_visible_candidate(&self) -> io::Result<Vec<CompletedMessage>> {
        self.read_candidate_pass(None, true)
    }

    fn read_candidate_pass(&self, observed: Option<&FileRevision>, may_retry: bool) -> io::Result<Vec<CompletedMessage>> {
        use std::hash::BuildHasher;
        let pass_budget = CANDIDATE_IO / 2;
        let fixed = 2 * self.header_bytes + self.anchor.len();
        if self.header_bytes == 0 || self.anchor.is_empty() || fixed >= pass_budget || self.candidate_rows.is_empty() {
            return Ok(Vec::new());
        }
        let mut file = platform::open_read(&self.path)?;
        let revision = FileRevision::from_file(&file)?;
        if observed.is_some_and(|prior| prior != &revision && (prior.key != revision.key || revision.len <= prior.len)) {
            return Err(platform::invalid("candidate changed before replay"));
        }
        let expected = self.candidate_revision.as_ref().ok_or_else(|| platform::invalid("unverified candidate"))?;
        if revision != *expected && (revision.key != expected.key || revision.len <= expected.len) {
            return Err(platform::invalid("candidate changed since indexing"));
        }
        self.verify_candidate_header(&mut file)?;
        file.seek(SeekFrom::Start(self.offset - self.anchor.len() as u64))?;
        let mut anchor = vec![0; self.anchor.len()];
        file.read_exact(&mut anchor)?;
        if anchor != self.anchor { return Err(platform::invalid("candidate tail changed")) }
        let mut budget = pass_budget - fixed;
        let mut rows = Vec::new();
        let openings = self.candidate_rows.iter().take(2);
        let recent = self.candidate_rows.iter().skip(2).rev();
        for row in openings.chain(recent) {
            if row.offset < self.header_bytes as u64 || row.offset.checked_add(row.bytes as u64).is_none_or(|end| end > expected.len) {
                return Err(platform::invalid("invalid candidate record position"));
            }
            let cost = row.bytes + 1;
            if cost <= budget {
                budget -= cost;
                rows.push(row);
            }
        }
        rows.sort_unstable_by_key(|row| row.offset);
        let mut messages = Vec::new();
        let mut bytes = Vec::new();
        for row in rows {
            file.seek(SeekFrom::Start(row.offset - 1))?;
            bytes.resize(row.bytes + 1, 0);
            file.read_exact(&mut bytes)?;
            let line = &bytes[1..];
            if bytes[0] != b'\n' || !line.ends_with(b"\n") || self.row_hasher.hash_one(line) != row.hash {
                return Err(platform::invalid("candidate record changed"));
            }
            let event: Value = serde_json::from_slice(line).map_err(|_| platform::invalid("invalid candidate record"))?;
            let payload = &event["payload"];
            if event["type"] != "response_item" || payload["type"] != "message" ||
                payload["thread_id"].as_str().is_some_and(|id| !id.eq_ignore_ascii_case(&self.snapshot.thread_id)) {
                return Err(platform::invalid("candidate record identity mismatch"));
            }
            let (role, parts) = visible_message(payload, true)
                .ok_or_else(|| platform::invalid("candidate record is not a visible message"))?;
            for text in parts.into_iter().filter(|part| !part.is_empty()) {
                if messages.len() == LIVE_MAX_MESSAGES { break }
                messages.push(CompletedMessage { turn:row.turn, role:role.to_owned(), text:text.to_owned(), completed:true });
            }
        }
        self.verify_candidate_header(&mut file)?;
        if platform::final_path(&file)? != self.path { return Err(platform::invalid("candidate path changed")) }
        let after = FileRevision::from_file(&platform::open_read(&self.path)?)?;
        if after != revision {
            if may_retry && after.key == revision.key && after.len > revision.len {
                return self.read_candidate_pass(Some(&after), false);
            }
            return Err(platform::invalid("candidate changed during read"));
        }
        Ok(candidate_excerpts(messages))
    }
}

fn candidate_excerpts(messages: Vec<CompletedMessage>) -> Vec<CompletedMessage> {
    if messages.iter().map(|m| m.text.len()).sum::<usize>() <= CANDIDATE_BYTES { return messages }
    // Preserve small messages whole; share the remaining bytes among long messages.
    let (mut low, mut high) = (0, CANDIDATE_BYTES);
    while low < high {
        let cap = low + (high - low).div_ceil(2);
        if messages.iter().map(|m| cap.min(m.text.len())).sum::<usize>() <= CANDIDATE_BYTES {
            low = cap;
        } else {
            high = cap - 1;
        }
    }
    let mut extra_slots = LIVE_MAX_MESSAGES - messages.len();
    let mut output = Vec::new();
    for message in messages {
        if message.text.len() <= low { output.push(message); continue }
        let pieces = (low / 512).clamp(1, 7).min(1 + extra_slots);
        extra_slots -= pieces - 1;
        let width = low / pieces;
        for piece in 0..pieces {
            let start = if pieces == 1 { (message.text.len() - width) / 2 }
                else { (message.text.len() - width) * piece / (pieces - 1) };
            let from = message.text.ceil_char_boundary(start);
            let to = message.text.floor_char_boundary(start + width);
            if from < to {
                output.push(CompletedMessage { turn:message.turn, role:message.role.clone(),
                    text:message.text[from..to].to_owned(), completed:true });
            }
        }
    }
    output
}

pub struct Collector {
    home: PathBuf,
    allowed: Option<BTreeSet<String>>,
    catalog: BTreeMap<String, Candidate>,
    tails: BTreeMap<String, Tail>,
    pending: VecDeque<String>,
    watches: BTreeMap<PathBuf, platform::Watch>,
    scope_confirmed: bool,
    last_scan: Option<Instant>,
    diagnostics: Diagnostics,
    generation: u64,
    live: bool,
    active: BTreeSet<String>,
    active_ambiguous: bool,
}

impl Collector {
    pub fn open(root: PathBuf) -> io::Result<Self> {
        Self::initialize(root, None, false)
    }

    pub fn open_live(root: PathBuf) -> io::Result<Self> {
        Self::initialize(root, None, true)
    }

    pub fn with_allowed_ids(root: PathBuf, ids: &[String]) -> io::Result<Self> {
        let allowed: BTreeSet<_> = ids
            .iter()
            .map(|id| {
                parse_reference(id).ok_or_else(|| platform::invalid("invalid thread reference"))
            })
            .collect::<io::Result<_>>()?;
        if allowed.is_empty() || allowed.len() != ids.len() {
            return Err(platform::invalid("empty or duplicate thread scope"));
        }
        Self::initialize(root, Some(allowed), false)
    }

    fn initialize(home: PathBuf, allowed: Option<BTreeSet<String>>, live: bool) -> io::Result<Self> {
        let home = platform::canonical_root(&home)?;
        let mut collector = Self {
            home,
            allowed,
            catalog: BTreeMap::new(),
            tails: BTreeMap::new(),
            pending: VecDeque::new(),
            watches: BTreeMap::new(),
            scope_confirmed: false,
            last_scan: None,
            diagnostics: Diagnostics::default(),
            generation: 0,
            live,
            active: BTreeSet::new(),
            active_ambiguous: false,
        };
        collector.diagnostics.restricted_scope = collector.allowed.is_some();
        collector.ensure_watches();
        Ok(collector)
    }

    fn roots(&self) -> [PathBuf; 2] {
        [
            self.home.join("sessions"),
            self.home.join("archived_sessions"),
        ]
    }

    fn ensure_watches(&mut self) {
        for directory in self.roots() {
            if !self.watches.contains_key(&directory) {
                if let Ok(watch) = platform::Watch::open(&directory) {
                    self.watches.insert(directory, watch);
                }
            }
        }
        self.diagnostics.watched_roots = self.watches.len();
    }

    pub fn refresh(&mut self) -> io::Result<()> {
        let mut changed = BTreeSet::new();
        let mut recheck_all = false;
        self.watches.retain(|_, watch| match watch.changed() {
            Ok(Some(notice)) => {
                self.diagnostics.native_notifications += 1;
                self.diagnostics.overflows += u64::from(notice.overflow);
                recheck_all |= notice.overflow;
                let matches: Vec<_> = notice
                    .paths
                    .iter()
                    .filter_map(|path| {
                        let id = parse_rollout_name(path.file_name()?.to_str()?)?;
                        self.allowed
                            .as_ref()
                            .is_none_or(|scope| scope.contains(&id))
                            .then_some(id)
                    })
                    .collect();
                if notice.overflow || !matches.is_empty() {
                    self.diagnostics.relevant_notifications += 1;
                }
                changed.extend(matches);
                true
            }
            Ok(None) => true,
            Err(_) => {
                recheck_all = true;
                false
            }
        });
        if recheck_all
            || !changed.is_empty()
            || self
                .last_scan
                .is_none_or(|time| time.elapsed() >= RECONCILE_INTERVAL)
        {
            self.reconcile(&changed, recheck_all)?;
        }
        let mut continuations = Vec::new();
        let live_pass = Instant::now();
        for _ in 0..FILES_PER_REFRESH {
            if self.live && live_pass.elapsed() >= Duration::from_millis(35) { break; }
            let Some(id) = self.pending.pop_front() else {
                break;
            };
            let Some(candidate) = self.catalog.get(&id) else {
                continue;
            };
            let previous = self.tails.remove(&id);
            let fingerprints_allowed = self
                .tails
                .values()
                .map(|tail| tail.fingerprint_bytes)
                .sum::<usize>()
                < 32 * 1024 * 1024;
            match read_candidate(&id, candidate, previous, fingerprints_allowed, self.live) {
                Ok((mut tail, pending_read)) => {
                    self.generation = self.generation.wrapping_add(1);
                    tail.snapshot.generation = self.generation;
                    if tail.snapshot.fingerprint_epoch == 0 {
                        tail.snapshot.fingerprint_epoch = self.generation;
                    }
                    if pending_read {
                        continuations.push(id.clone());
                    }
                    self.tails.insert(id, tail);
                }
                Err(_) => {
                    // The unavailable file no longer has a publishable snapshot.
                }
            }
        }
        self.pending.extend(continuations);
        if self.live {
            self.pending.make_contiguous().sort_by_key(|id| !self.active.contains(id));
        }
        self.diagnostics.indexed_sessions = self.tails.len();
        self.diagnostics.incomplete_sessions = self.catalog.len().saturating_sub(
            self.tails
                .iter()
                .filter(|(id, tail)| {
                    self.catalog
                        .get(*id)
                        .is_some_and(|candidate| candidate.stamp == tail.stamp)
                        && tail.ready()
                })
                .count(),
        );
        if self.live {
            self.diagnostics.live_active_sessions = self.active.len();
            self.diagnostics.live_active_incomplete = self.active.iter().filter(|id| !self.live_can_bind(id)).count();
            self.diagnostics.live_active_invalid = self.active.iter().filter(|id| self.tails.get(*id).is_some_and(|tail| tail.invalid_lines != 0)).count();
            self.diagnostics.live_large_non_body_skipped = self.tails.values().map(|tail| tail.skipped_non_body).sum();
            self.diagnostics.live_large_unclassified = self.tails.values().map(|tail| tail.unclassified_large).sum();
        }
        Ok(())
    }

    fn reconcile(&mut self, changed: &BTreeSet<String>, recheck_all: bool) -> io::Result<()> {
        self.ensure_watches();
        let mut candidates = BTreeMap::<String, Vec<Candidate>>::new();
        let mut complete = true;
        let mut present = false;
        for root in self.roots() {
            match platform::plain_path(&root) {
                Ok(()) => {
                    present = true;
                    if scan(&root, 0, self.allowed.as_ref(), &mut candidates).is_err() {
                        complete = false;
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(_) => complete = false,
            }
        }
        self.diagnostics.ambiguous_ids = candidates
            .values()
            .filter(|matches| matches.len() > 1)
            .count();
        if self.live {
            let mut recent = candidates.iter().map(|(id, paths)| {
                (id, paths.iter().map(|candidate| candidate.stamp.modified).max().flatten(), paths.len())
            }).collect::<Vec<_>>();
            recent.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| right.0.cmp(left.0)));
            let active = recent.iter().take(LIVE_ACTIVE_SESSIONS);
            self.active_ambiguous = active.clone().any(|entry| entry.2 != 1);
            self.active = active.map(|(id, _, _)| (*id).clone()).collect();
        }
        self.catalog = candidates
            .into_iter()
            .filter_map(|(id, mut matches)| {
                (matches.len() == 1).then(|| (id, matches.pop().expect("one candidate")))
            })
            .collect();
        self.tails.retain(|id, tail| {
            self.catalog
                .get(id)
                .is_some_and(|candidate| candidate.path == tail.path)
        });
        let mut wanted: BTreeSet<_> = self
            .catalog
            .iter()
            .filter_map(|(id, candidate)| {
                let up_to_date = self.tails.get(id).is_some_and(|tail| {
                    tail.stamp == candidate.stamp && tail.offset == candidate.stamp.size
                });
                (!up_to_date || recheck_all || changed.contains(id)).then(|| id.clone())
            })
            .collect();
        self.pending.retain(|id| wanted.remove(id));
        let mut recent: Vec<_> = wanted.into_iter().collect();
        recent.sort_by(|left, right| {
            self.catalog[right]
                .stamp
                .modified
                .cmp(&self.catalog[left].stamp.modified)
        });
        for id in recent.into_iter().rev() {
            self.pending.push_front(id);
        }
        if self.live { self.pending.make_contiguous().sort_by_key(|id| !self.active.contains(id)); }
        self.scope_confirmed = complete && present;
        self.last_scan = Some(Instant::now());
        self.diagnostics.reconciliations += 1;
        Ok(())
    }

    pub fn session(&self, id: &str) -> Option<&SessionSnapshot> {
        let candidate = self.catalog.get(id)?;
        self.tails
            .get(id)
            .filter(|tail| tail.stamp == candidate.stamp)
            .map(|tail| &tail.snapshot)
    }

    pub fn sessions(&self) -> impl Iterator<Item = &SessionSnapshot> {
        self.tails.keys().filter_map(|id| self.session(id))
    }

    pub fn catalog_revision(&self) -> (u64, u64) {
        (self.generation, self.diagnostics.reconciliations)
    }

    pub fn ledger_snapshot(&self) -> Value {
        activity::ledger_snapshot(
            self.sessions()
                .map(|session| (session.thread_id.as_str(), &session.activity)),
            self.coverage_complete(),
        )
    }

    pub fn workbench_snapshot(&self, id: &str) -> Option<Value> {
        let session = self.session(id)?;
        let partial = self.tails.get(id).is_none_or(|tail| tail.offset != tail.stamp.size || tail.invalid_lines > 0 || tail.skipped_non_body > 0 || tail.unclassified_large > 0);
        let children = self.sessions().filter(|child| child.workbench.parent_thread.as_deref() == Some(id));
        Some(session.workbench.snapshot(session, partial, children))
    }

    pub fn local_analytics(&self) -> Value {
        activity::local_analytics(self.sessions(), self.coverage_complete(), false)
    }

    pub fn dashboard_analytics(&self) -> Value {
        activity::dashboard_analytics(self.sessions(), self.coverage_complete())
    }

    pub fn workbench_analytics(&self) -> Value {
        activity::local_analytics(self.sessions(), self.coverage_complete(), true)
    }

    pub fn latest_account_quota<'a>(&'a self, current: &'a SessionSnapshot) -> QuotaReadings<'a> {
        fn codex_stamp(session: &SessionSnapshot) -> Option<&str> {
            session.quota.iter().find(|row| row.pool.as_deref() == Some("codex"))
                .and_then(|row| row.sampled_at.as_deref())
        }

        let mut source = current;
        let mut latest = codex_stamp(current);
        if let Some(account) = current.activity.account_id.as_deref() {
            for session in self.sessions().filter(|s| s.activity.account_id.as_deref() == Some(account)) {
                let stamp = codex_stamp(session);
                if activity::compare_at(stamp, latest).is_gt() {
                    source = session;
                    latest = stamp;
                }
            }
        }
        // Only the Codex pool can be shared across verified same-account chats.
        // Replacing the whole pool also withdraws periods absent from its latest report.
        let windows = source.quota.iter().filter(|row| row.pool.as_deref() == Some("codex"))
            .chain(current.quota.iter().filter(|row| row.pool.as_deref() != Some("codex")))
            .cloned().collect();
        let (sampled_at, plan_type) = if activity::compare_at(latest, current.quota_sampled_at.as_deref()).is_gt() {
            (latest, source.quota_plan_type.as_deref())
        } else {
            (current.quota_sampled_at.as_deref(), current.quota_plan_type.as_deref())
        };
        QuotaReadings { windows, sampled_at, plan_type }
    }

    pub fn rescan_next_refresh(&mut self) {
        self.last_scan = None;
    }

    /// The indexed file generations remain visible while fresh data is pending.
    /// The usable snapshot and coverage are independently checked.
    pub fn fingerprint_catalog(&self) -> impl Iterator<Item = (&str, u64)> {
        self.tails
            .iter()
            .map(|(id, tail)| (id.as_str(), tail.snapshot.fingerprint_epoch))
    }

    pub fn live_fingerprint_catalog(&self) -> Vec<(&str, u64, bool)> {
        let mut catalog = self.tails.iter()
            .filter(|(id, tail)| self.catalog.get(*id).is_some_and(|entry| entry.stamp == tail.stamp))
            .map(|(id, tail)| (id.as_str(), tail.snapshot.fingerprint_epoch, self.active.contains(id)))
            .collect::<Vec<_>>();
        catalog.sort_by_key(|(id, _, active)| (!active, std::cmp::Reverse(self.catalog[*id].stamp.modified)));
        catalog
    }

    pub fn active_coverage_complete(&self) -> bool {
        self.scope_confirmed && !self.active_ambiguous && !self.active.is_empty()
            && self.active.iter().all(|id| self.live_can_bind(id))
    }

    pub fn active_seeding_pending(&self) -> bool {
        self.last_scan.is_none() || self.pending.iter().any(|id| self.active.contains(id))
    }

    pub fn history_indexing(&self) -> bool {
        self.last_scan.is_none() || !self.pending.is_empty()
    }

    pub fn candidate_count(&self) -> usize { self.catalog.len() }

    pub(crate) fn candidate_messages(&self, id: &str) -> Vec<CompletedMessage> {
        if !self.live || !self.scope_confirmed || !self.live_can_bind(id) { return Vec::new() }
        self.tails.get(id).and_then(|tail| tail.read_visible_candidate().ok()).unwrap_or_default()
    }

    pub fn candidate_current(&self, id: &str, epoch: u64) -> bool {
        if !self.live || !self.scope_confirmed || !self.live_can_bind(id) { return false }
        let Some(tail) = self.tails.get(id) else { return false };
        if epoch == 0 || tail.snapshot.fingerprint_epoch != epoch { return false }
        let Some(expected) = &tail.candidate_revision else { return false };
        platform::open_read(&tail.path).and_then(|file| FileRevision::from_file(&file))
            .is_ok_and(|current| current == *expected || (current.key == expected.key && current.len > expected.len &&
                tail.read_candidate_pass(Some(&current), true).is_ok_and(|rows| !rows.is_empty())))
    }

    pub(crate) fn prioritize_candidate(&mut self, id: &str) -> bool {
        if !self.catalog.contains_key(id) { return false }
        let Some(at) = self.pending.iter().position(|pending| pending == id) else { return false };
        if at != 0 {
            let candidate = self.pending.remove(at).expect("position belongs to pending queue");
            self.pending.push_front(candidate);
        }
        true
    }

    pub fn scope_confirmed(&self) -> bool { self.scope_confirmed }

    pub fn live_can_bind(&self, id: &str) -> bool {
        self.catalog.get(id).zip(self.tails.get(id))
            .is_some_and(|(entry, tail)| entry.stamp == tail.stamp && tail.ready())
    }

    /// Consume the completed texts once they are ready for one-way fingerprint indexing.
    /// The caller must replay if the index worker does not acknowledge the batch.
    pub fn take_messages(&mut self, id: &str) -> Vec<CompletedMessage> {
        let Some(tail) = self.tails.get_mut(id) else {
            return Vec::new();
        };
        tail.fingerprint_bytes = 0;
        std::mem::take(&mut tail.snapshot.messages)
    }

    /// On fingerprint worker loss, reconstruct batches from the same verified rollout roots.
    pub fn replay_fingerprints(&mut self) {
        self.last_scan = None;
        self.tails.clear();
        self.scope_confirmed = false;
    }

    pub fn coverage_complete(&self) -> bool {
        self.scope_confirmed
            && self.diagnostics.ambiguous_ids == 0
            && self.pending.is_empty()
            && self.diagnostics.incomplete_sessions == 0
            && self
                .allowed
                .as_ref()
                .is_none_or(|ids| ids.len() == self.tails.len())
    }

    pub fn diagnostics(&self) -> Diagnostics {
        self.diagnostics
    }
}

pub fn parse_reference(value: &str) -> Option<String> {
    let mut id = value.trim();
    if let Some(rest) = id.strip_prefix("codex://threads/") {
        id = rest;
    }
    let bytes = id.as_bytes();
    if bytes.len() != 36
        || bytes.iter().enumerate().any(|(i, &byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                byte != b'-'
            } else {
                !byte.is_ascii_hexdigit()
            }
        })
        || bytes.iter().all(|&byte| matches!(byte, b'0' | b'-'))
    {
        return None;
    }
    Some(id.to_ascii_lowercase())
}

fn parse_rollout_name(name: &str) -> Option<String> {
    let value = name.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    let (stamp, rest) = value.split_at_checked(19)?;
    let id = rest.strip_prefix('-')?;
    if !valid_rollout_stamp(stamp) {
        return None;
    }
    parse_reference(id)
}

fn valid_rollout_stamp(stamp: &str) -> bool {
    stamp.len() == 19
        && stamp.bytes().enumerate().all(|(i, byte)| match i {
            4 | 7 | 13 | 16 => byte == b'-',
            10 => byte == b'T',
            _ => byte.is_ascii_digit(),
        })
}

pub(crate) fn valid_timestamp(stamp: &str) -> bool {
    let bytes = stamp.as_bytes();
    if bytes.len() < 20 || bytes.len() > 30 || bytes.last() != Some(&b'Z') {
        return false;
    }
    bytes[..19].iter().enumerate().all(|(i, &byte)| match i {
        4 | 7 => byte == b'-',
        10 => byte == b'T',
        13 | 16 => byte == b':',
        _ => byte.is_ascii_digit(),
    }) && (bytes.len() == 20
        || (bytes[19] == b'.'
            && bytes.len() > 21
            && bytes[20..bytes.len() - 1].iter().all(u8::is_ascii_digit)))
}

fn is_current(previous: Option<&str>, next: Option<&str>) -> bool {
    match (previous, next) {
        (None, _) => true,
        (Some(_), None) => false,
        (Some(old), Some(new)) => {
            let whole = new[..19].cmp(&old[..19]);
            whole.is_gt() || (whole.is_eq() && fraction(new) >= fraction(old))
        }
    }
}

fn fraction(stamp: &str) -> [u8; 9] {
    let mut result = [b'0'; 9];
    if stamp.len() > 20 {
        let frac = &stamp.as_bytes()[20..stamp.len() - 1];
        result[..frac.len()].copy_from_slice(frac);
    }
    result
}

fn scan(
    root: &Path,
    level: usize,
    allowed: Option<&BTreeSet<String>>,
    seen: &mut BTreeMap<String, Vec<Candidate>>,
) -> io::Result<()> {
    platform::plain_path(root)?;
    let mut error = None;
    for result in fs::read_dir(root)? {
        let entry = match result {
            Ok(entry) => entry,
            Err(err) => {
                error = Some(err);
                continue;
            }
        };
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if let Some(id) = parse_rollout_name(name) {
            if allowed.is_some_and(|scope| !scope.contains(&id)) {
                continue;
            }
            match fs::symlink_metadata(entry.path()) {
                Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                    seen.entry(id).or_default().push(Candidate {
                        path: entry.path(),
                        stamp: Stamp::from_metadata(&metadata),
                    });
                }
                Ok(_) => error = Some(platform::invalid("rollout is not a plain file")),
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => error = Some(err),
            }
        } else if level < 3
            && name.len() == if level == 0 { 4 } else { 2 }
            && name.bytes().all(|byte| byte.is_ascii_digit())
        {
            match scan(&entry.path(), level + 1, allowed, seen) {
                Ok(()) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => error = Some(err),
            }
        }
    }
    error.map_or(Ok(()), Err)
}

fn read_candidate(
    id: &str,
    candidate: &Candidate,
    previous: Option<Tail>,
    fingerprints_allowed: bool,
    live: bool,
) -> io::Result<(Tail, bool)> {
    let mut file = platform::open_read(&candidate.path)?;
    let key = platform::file_key(&file)?;
    let stamp = Stamp::from_metadata(&file.metadata()?);
    let revision = if live { FileRevision::from_file(&file).ok() } else { None };
    let mut tail = match previous {
        Some(tail) if tail.verify_position(&mut file, key, stamp)? &&
            (tail.stamp.size != stamp.size || tail.candidate_revision.is_none() ||
                tail.candidate_revision == revision) => tail,
        _ => Tail::new(candidate.path.clone(), id, key, stamp, live),
    };
    let is_initial = tail.offset == 0;
    let start = tail.oversized_resume.as_ref().map_or(tail.offset, |(offset, _)| *offset);
    file.seek(SeekFrom::Start(start))?;
    let end = stamp.size.min(start.saturating_add(PASS_BUDGET));
    let mut reader = BufReader::new((&mut file).take(end - start));
    let mut line = Vec::new();
    let mut pending_read = end < stamp.size;

    if is_initial {
        let size = (&mut reader)
            .take(LINE_BUDGET as u64)
            .read_until(b'\n', &mut line)?;
        if size == 0 || !line.ends_with(b"\n") {
            return Err(platform::invalid("session metadata unavailable"));
        }
        let header: Value = serde_json::from_slice(&line)
            .map_err(|_| platform::invalid("invalid session metadata"))?;
        if header["type"] != "session_meta"
            || header["payload"]["id"]
                .as_str()
                .and_then(parse_reference)
                .as_deref()
                != Some(id)
        {
            return Err(platform::invalid("session identity mismatch"));
        }
        tail.snapshot.activity.metadata(&header);
        tail.snapshot.workbench.observed(&header, 0, activity::source_timestamp(&header["timestamp"]));
        tail.header_bytes = size;
        tail.offset = size as u64;
    }
    if let Some((resume, mut record)) = tail.oversized_resume.take() {
        let (consumed, complete) = skip_line(&mut reader, end - resume, &mut line, &mut record)?;
        if complete {
            record.complete(&mut tail, fingerprints_allowed, reader.get_mut().get_mut(), resume + consumed)?;
            tail.offset = resume + consumed;
        } else {
            tail.oversized_resume = Some((resume + consumed, record));
        }
    }
    while tail.oversized_resume.is_none() && tail.offset < end {
        line.clear();
        let size = (&mut reader)
            .take(LINE_BUDGET as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if size == 0 {
            break;
        }
        if size <= LINE_BUDGET && line.ends_with(b"\n") {
            match serde_json::from_slice::<Value>(&line) {
                Ok(event) => {
                    if !tail.apply(&event, fingerprints_allowed, Some(&line)) {
                        pending_read = true;
                        break;
                    }
                }
                Err(_) if line.iter().all(u8::is_ascii_whitespace) => {}
                Err(_) => tail.invalid_lines += 1,
            }
            tail.offset += size as u64;
        } else if size > LINE_BUDGET {
            let mut record = OversizedRecord::new(&line, live);
            let (rest, complete) = if line.ends_with(b"\n") {
                (0, true)
            } else {
                skip_line(&mut reader, end - tail.offset - size as u64, &mut line, &mut record)?
            };
            let next = tail.offset + size as u64 + rest;
            if complete {
                record.complete(&mut tail, fingerprints_allowed, reader.get_mut().get_mut(), next)?;
                tail.offset = next;
            } else {
                tail.oversized_resume = Some((next, record));
            }
        } else {
            break;
        }
    }
    drop(reader);

    let archived_bound = stamp.size;
    let after = Stamp::from_metadata(&file.metadata()?);
    if after.size < archived_bound
        || (after.size == stamp.size && after.modified != stamp.modified)
        || platform::final_path(&file)? != candidate.path
    {
        return Err(platform::invalid("rollout changed during read"));
    }
    let anchor_size = tail.offset.min(64) as usize;
    file.seek(SeekFrom::Start(tail.offset - anchor_size as u64))?;
    tail.anchor.resize(anchor_size, 0);
    file.read_exact(&mut tail.anchor)?;
    tail.stamp = stamp;
    tail.candidate_revision = revision.filter(|prior| tail.ready() && FileRevision::from_file(&file).ok().as_ref() == Some(prior));
    Ok((tail, pending_read))
}

enum OversizedRecord {
    NonBody,
    InlineImage { json: Vec<u8>, open: bool },
    Compaction,
    Unknown,
}

impl OversizedRecord {
    fn new(prefix: &[u8], live: bool) -> Self {
        if !live { return Self::Unknown; }
        if oversized_non_body(prefix) { return Self::NonBody; }
        if prefix_member(prefix, "type").and_then(prefix_string).is_some_and(|(kind, _)| kind == "compacted") {
            return Self::Compaction;
        }
        if let Some(image) = inline_image_url(prefix) {
            let end = prefix.len() - image.len() + 1;
            let mut record = Self::InlineImage { json: prefix[..end].to_vec(), open: true };
            record.push(&prefix[end..]);
            return record;
        }
        Self::Unknown
    }

    fn push(&mut self, mut chunk: &[u8]) {
        let Self::InlineImage { json, open } = self else { return; };
        if *open {
            let next = chunk.iter().position(|byte| !byte.is_ascii_graphic() || matches!(byte, b'"' | b'\\'));
            let Some(at) = next else { return; };
            if chunk[at] != b'"' { *self = Self::Unknown; return; }
            *open = false;
            chunk = &chunk[at..];
        }
        json.extend_from_slice(chunk);
        while let Some(image) = inline_image_url(json) {
            let start = json.len() - image.len() + 1;
            match json[start..].iter().position(|byte| !byte.is_ascii_graphic() || matches!(byte, b'"' | b'\\')) {
                Some(end) if json[start + end] == b'"' => { json.drain(start..start + end); }
                Some(_) => { *self = Self::Unknown; return; }
                None => { json.truncate(start); *open = true; break; }
            }
        }
        if json.len() > LINE_BUDGET { *self = Self::Unknown; }
    }

    fn complete(self, tail: &mut Tail, fingerprints_allowed: bool, file: &mut File, end: u64) -> io::Result<()> {
        let skipped = match self {
            Self::NonBody => true,
            Self::InlineImage { json, open: false } => serde_json::from_slice::<Value>(&json).ok()
                .is_some_and(|event| tail.apply(&event, fingerprints_allowed, None)),
            Self::Compaction => read_compaction_metadata(file, tail.offset, end)?
                .is_some_and(|event| tail.apply(&event, fingerprints_allowed, None)),
            _ => false,
        };
        tail.invalid_lines += u64::from(!skipped);
        tail.skipped_non_body += u64::from(skipped);
        tail.unclassified_large += u64::from(!skipped);
        Ok(())
    }
}

fn read_compaction_metadata(file: &mut File, start: u64, end: u64) -> io::Result<Option<Value>> {
    use serde::Deserialize;
    use serde::de::{IgnoredAny, SeqAccess, Visitor};

    fn skip_history<'de, D: serde::Deserializer<'de>>(de: D) -> Result<(), D::Error> {
        struct History;
        impl<'de> Visitor<'de> for History {
            type Value = ();
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("a replacement history array") }
            fn visit_seq<A: SeqAccess<'de>>(self, mut values: A) -> Result<(), A::Error> {
                while values.next_element::<IgnoredAny>()?.is_some() {}
                Ok(())
            }
        }
        de.deserialize_seq(History)
    }
    #[derive(Deserialize)]
    struct Compaction { #[serde(rename = "type")] kind: String, timestamp: Option<String>, payload: Payload }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(rename = "replacement_history", deserialize_with = "skip_history")]
        _history: (),
        id: Option<String>,
        thread_id: Option<String>,
        turn_id: Option<String>,
        #[serde(rename = "type")]
        kind: Option<String>,
    }
    // Project metadata from the original handle. Keep the replay bounded so one
    // exceptional record cannot monopolize the foreground collector worker.
    let length = end - start;
    if length > 4 * PASS_BUDGET { return Ok(None); }
    let position = file.stream_position()?;
    file.seek(SeekFrom::Start(start))?;
    let event = serde_json::from_reader::<_, Compaction>(BufReader::new(file.by_ref().take(length))).ok();
    file.seek(SeekFrom::Start(position))?;
    Ok(event.filter(|event| event.kind == "compacted").map(|event| serde_json::json!({
        "type":event.kind, "timestamp":event.timestamp, "payload":{
            "id":event.payload.id, "thread_id":event.payload.thread_id,
            "turn_id":event.payload.turn_id, "type":event.payload.kind
        }
    })))
}

fn inline_image_url(prefix: &[u8]) -> Option<&[u8]> {
    if prefix_member(prefix, "type").and_then(prefix_string)?.0 != "response_item" { return None; }
    let payload = prefix_member(prefix, "payload")?;
    if prefix_member(payload, "type").and_then(prefix_string)?.0 != "message" { return None; }
    let mut content = prefix_member(payload, "content")?.strip_prefix(b"[")?.trim_ascii_start();
    loop {
        let kind = prefix_member(content, "type").and_then(prefix_string)?.0;
        if matches!(kind.as_str(), "input_image" | "output_image") {
            if let Some(url) = prefix_member(content, "image_url").filter(|url| url.starts_with(b"\"data:image/")) {
                return Some(url);
            }
        }
        let end = prefix_value_end(content)?;
        content = content[end..].trim_ascii_start().strip_prefix(b",")?.trim_ascii_start();
    }
}

// Rollout JSONL puts the event discriminator before the payload and its
// discriminator before the body. Inspect exact object members instead of
// searching the first MiB for marker strings that could appear inside text.
fn oversized_non_body(prefix: &[u8]) -> bool {
    let Some((kind, payload)) = prefix_member(prefix, "type").zip(prefix_member(prefix, "payload")) else { return false; };
    let Some(kind) = prefix_string(kind).map(|(kind, _)| kind) else { return false; };
    let value = prefix_member(payload, "type").and_then(prefix_string).map(|(kind, _)| kind);
    match (kind.as_str(), value.as_deref()) {
        ("response_item", Some("function_call_output" | "custom_tool_call_output" | "function_call"
            | "custom_tool_call" | "web_search_call" | "image_generation_call" | "image_generation_result"
            | "computer_call_output" | "local_shell_call" | "mcp_call" | "tool_search_output" | "reasoning")) => true,
        ("event_msg", Some("exec_command_end" | "exec_command_output_delta" | "patch_apply_end"
            | "mcp_tool_call_end" | "image_view" | "view_image_tool_call" | "terminal_interaction"
            | "item_completed")) => true,
        _ => false,
    }
}

fn prefix_member<'a>(object: &'a [u8], wanted: &str) -> Option<&'a [u8]> {
    let mut input = object.trim_ascii_start().strip_prefix(b"{")?;
    loop {
        let (key, rest) = prefix_string(input)?;
        input = rest.trim_ascii_start().strip_prefix(b":")?.trim_ascii_start();
        if key == wanted { return Some(input); }
        let end = prefix_value_end(input)?;
        input = input[end..].trim_ascii_start().strip_prefix(b",")?;
    }
}

fn prefix_string(input: &[u8]) -> Option<(String, &[u8])> {
    let input = input.trim_ascii_start();
    if input.first() != Some(&b'"') { return None; }
    let end = prefix_value_end(input)?;
    if end > 256 { return None; }
    Some((serde_json::from_slice(&input[..end]).ok()?, &input[end..]))
}

fn prefix_value_end(input: &[u8]) -> Option<usize> {
    let mut stack = Vec::new();
    let mut quoted = false;
    let mut escaped = false;
    for (index, byte) in input.iter().copied().enumerate() {
        if quoted {
            if escaped { escaped = false; }
            else if byte == b'\\' { escaped = true; }
            else if byte == b'"' {
                quoted = false;
                if stack.is_empty() { return Some(index + 1); }
            }
            continue;
        }
        match byte {
            b'"' => quoted = true,
            b'{' => stack.push(b'}'),
            b'[' => stack.push(b']'),
            b'}' | b']' => {
                if stack.pop()? != byte { return None; }
                if stack.is_empty() { return Some(index + 1); }
            }
            b',' if stack.is_empty() => return Some(index),
            _ => {}
        }
        if stack.len() > 32 { return None; }
    }
    None
}

fn skip_line(
    reader: &mut impl BufRead,
    limit: u64,
    buffer: &mut Vec<u8>,
    record: &mut OversizedRecord,
) -> io::Result<(u64, bool)> {
    let mut consumed = 0;
    while consumed < limit {
        buffer.clear();
        let count = (&mut *reader)
            .take((limit - consumed).min(65_536))
            .read_until(b'\n', buffer)?;
        if count == 0 {
            break;
        }
        record.push(buffer);
        consumed += count as u64;
        if buffer.ends_with(b"\n") {
            return Ok((consumed, true));
        }
    }
    Ok((consumed, false))
}
