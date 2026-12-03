use crate::{collectors::{quota_sample_current, unix_millis}, m3_cli::{atomic_text, optional_text}, no_reparse, runtime_root};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, process, sync::{Mutex, OnceLock}};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
static CLI_GATE: Mutex<()> = Mutex::new(());

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Store {
    preferences: Value,
    undo: Option<Value>,
    reminders: BTreeMap<String, u64>,
}

fn settings_path() -> PathBuf { runtime_root().join("daily").join("release-preferences.json") }

fn defaults() -> Value {
    json!({
        "windowPreferences":{"scope":"all","global":{"mode":"default","tokens":null},"models":{}},
        "quotaReminder":{"enabled":false,"period":"short","remaining":15},
        "reducedMotion":false,"draftEnabled":false,"titleCandidateEnabled":false,
        "instructionLevel":0,"recoveryEnabled":false,
    })
}

fn model_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 80 && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}

fn only(value: &Value, fields: &[&str]) -> bool {
    value.as_object().is_some_and(|object| object.keys().all(|key| fields.contains(&key.as_str())))
}

fn valid_budget(value: &Value) -> bool {
    only(value,&["mode","tokens"]) && match value["mode"].as_str() {
        Some("fixed" | "custom") => value["tokens"].as_u64().is_some_and(|count| (1024..=10_000_000).contains(&count)),
        Some("default" | "dynamic" | "max") => value["tokens"].is_null(),
        _ => false,
    }
}

fn valid_window(value: &Value) -> bool {
    only(value, &["scope", "global", "models"])
        && matches!(value["scope"].as_str(), Some("all" | "model"))
        && valid_budget(&value["global"])
        && value["models"].as_object().is_some_and(|models| models.len() <= 60 && models.iter().all(|(name, budget)| model_id(name) && valid_budget(budget)))
}

fn valid_patch(patch: &Value) -> bool {
    patch.as_object().is_some_and(|keys| keys.iter().all(|(name, value)| match name.as_str() {
        "windowPreferences" => valid_window(value),
        "quotaReminder" => only(value,&["enabled","period","remaining"]) && value["enabled"].is_boolean()
            && matches!(value["period"].as_str(), Some("short" | "week"))
            && value["remaining"].as_u64().is_some_and(|limit| (1..=99).contains(&limit)),
        "reducedMotion" | "draftEnabled" | "titleCandidateEnabled" | "recoveryEnabled" => value.is_boolean(),
        "instructionLevel" => value.as_u64().is_some_and(|level| level <= 4),
        _ => false,
    }))
}

fn combine(base: &mut Value, patch: &Value) {
    base.as_object_mut().expect("settings object").extend(patch.as_object().expect("validated patch").clone());
}

fn store() -> &'static Mutex<Store> {
    STORE.get_or_init(|| {
        let path = settings_path();
        let mut current = optional_text(&path).ok().flatten().and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
            .filter(|saved| valid_patch(&saved.preferences) && saved.undo.as_ref().is_none_or(valid_patch)
                && saved.reminders.len() <= 64).unwrap_or_default();
        let mut preferences = defaults();
        if valid_patch(&current.preferences) {
            combine(&mut preferences, &current.preferences);
        }
        current.preferences = preferences;
        Mutex::new(current)
    })
}

fn persist(next: &Store) -> Result<(), String> {
    let path = settings_path();
    no_reparse(&path).and_then(|_| fs::create_dir_all(path.parent().expect("settings parent")))
        .map_err(|_| "release-preferences-path")?;
    atomic_text(&path, &serde_json::to_string_pretty(next).map_err(|_| "release-preferences-invalid")?)
        .map_err(|_| "release-preferences-write".into())
}

pub fn current() -> Value {
    let current = store().lock().expect("release preferences");
    json!({"preferences":current.preferences,"recommendedBackup":current.undo.is_some()})
}

pub fn update(action: &str, patch: &Value) -> Result<Value, String> {
    let mut current = store().lock().map_err(|_| "release-preferences-unavailable")?;
    let mut next = current.clone();
    match action {
        "save-preferences" | "apply-recommended" if valid_patch(patch) => {
            if action == "apply-recommended" {
                let entries = patch.as_object().expect("validated patch");
                if entries.is_empty() { return Err("release-preferences-invalid".into()); }
                let mut undo = next.undo.take().unwrap_or_else(|| json!({}));
                let prior = undo.as_object_mut().expect("validated undo");
                for key in entries.keys() {
                    prior.entry(key.clone()).or_insert_with(|| next.preferences[key].clone());
                }
                next.undo = Some(undo);
            } else if let Some(undo) = &mut next.undo {
                // Preserve manual settings changed after applying the recommendations.
                let entries = undo.as_object_mut().expect("validated undo");
                for key in patch.as_object().expect("validated patch").keys() { entries.remove(key); }
                if entries.is_empty() { next.undo = None; }
            }
            combine(&mut next.preferences, patch);
        }
        "restore-recommended" => {
            let saved = next.undo.take().ok_or("no-recommended-backup")?;
            combine(&mut next.preferences, &saved);
        }
        _ => return Err("release-preferences-invalid".into()),
    }
    persist(&next)?;
    let response = json!({"preferences":next.preferences,"recommendedBackup":next.undo.is_some()});
    *current = next;
    Ok(response)
}

#[derive(Debug, PartialEq)]
struct QuotaReminder<'a> {
    pool: Option<&'a str>,
    remaining: f64,
    reset: u64,
}

fn threshold<'a>(verified: &'a Value, preference: &Value, now: u64) -> Option<QuotaReminder<'a>> {
    if preference["enabled"] != true || verified["sourceStatus"] != "observed" { return None; }
    let period = preference["period"].as_str()?;
    let limit = preference["remaining"].as_u64()? as f64;
    let mut pools = BTreeMap::new();
    for window in verified["windows"].as_array()?.iter().filter(|window| window["cycle"] == period) {
        let reset = window["resetsAt"].as_u64();
        let sampled_at = window.get("sampledAt").unwrap_or(&verified["sampledAt"]).as_str();
        if !quota_sample_current(sampled_at, reset, now) {
            continue;
        }
        let Some(used) = window["usedPercent"].as_f64().filter(|value| (0.0..=100.0).contains(value)) else { continue; };
        let pool = window["pool"].as_str().filter(|label| !label.trim().is_empty());
        let reading = QuotaReminder {pool, remaining: 100.0 - used, reset:reset?};
        pools.entry(pool).and_modify(|entry| *entry = None).or_insert(Some(reading));
    }
    let sole_pool = pools.len() == 1;
    pools.into_values().flatten()
        .filter(|reading| (sole_pool || reading.pool.is_some()) && reading.remaining <= limit)
        .min_by(|a,b| a.remaining.total_cmp(&b.remaining).then(a.reset.cmp(&b.reset)))
}

pub fn reminder(identity: &Value) -> Value {
    let now = unix_millis() / 1000;
    let mut current = store().lock().expect("release preferences");
    let preference = &current.preferences["quotaReminder"];
    let Some(QuotaReminder {pool, remaining, reset}) = threshold(&identity["quota"], preference, now) else { return Value::Null; };
    let period = preference["period"].as_str().unwrap_or_default().to_owned();
    let limit = preference["remaining"].as_u64().unwrap_or_default();
    let account = identity["activity"]["accountId"].as_str().unwrap_or("unknown");
    let key = format!("{reset}:{period}:{account}:{}",pool.unwrap_or_default());
    let mut first = false;
    let at = match current.reminders.get(&key) {
        Some(at) => Some(*at),
        None => {
            let mut next = current.clone();
            next.reminders.retain(|key, _| key.split_once(':').and_then(|(reset,_)| reset.parse::<u64>().ok()).is_some_and(|reset| reset > now));
            if next.reminders.len() >= 48 {
                if let Some(oldest) = next.reminders.iter().min_by_key(|(_,time)| *time).map(|(id,_)| id.clone()) { next.reminders.remove(&oldest); }
            }
            next.reminders.insert(key, now);
            if persist(&next).is_ok() { *current = next; first = true; Some(now) } else { None }
        }
    };
    json!({"active":true,"period":period,"remaining":remaining,"threshold":limit,"pool":pool,"resetAt":reset,"notifiedAt":at,"justTriggered":first})
}

fn cli_root() -> PathBuf { runtime_root().join("cli").join("window-profile") }

fn cli_choice(root: &Path) -> Result<Option<CliSelection>, String> {
    let path = root.join("viewer-window.json");
    optional_text(&path).map_err(|_| "cli-window-read")?
        .map(|raw| serde_json::from_str::<CliSelection>(&raw).map_err(|_| "cli-window-invalid".to_owned()))
        .transpose()
}

#[derive(Clone, Deserialize, Serialize)]
struct CliSelection {
    model: Option<String>,
    tokens: Option<u64>,
    original: Option<String>,
    installed: String,
    previous: Option<String>,
}

fn read_exact_config(root: &Path) -> Result<Option<String>, String> {
    optional_text(&root.join("config.toml")).map_err(|_| "cli-window-read".into())
}

fn exact_own_values(config: Option<&str>) -> Option<(Option<&str>, Option<u64>)> {
    // Keep the dedicated profile narrowly scoped. Profiles with additional configuration
    // are preserved untouched and must be managed through the official CLI.
    let mut model = None;
    let mut tokens = None;
    for line in config.unwrap_or_default().lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') { continue; }
        let (key, value) = line.split_once('=')?;
        match key.trim() {
            "model" if model.is_none() => model = Some(value.trim().strip_prefix('"')?.strip_suffix('"')?.trim()).filter(|id| model_id(id)),
            "model_context_window" if tokens.is_none() => tokens = Some(value.trim().parse::<u64>().ok()?),
            _ => return None,
        }
    }
    Some((model, tokens))
}

fn cli_state(root: &Path) -> Value {
    let Ok(choice) = cli_choice(root) else { return json!({"status":"unavailable","scope":"viewer-owned-isolated-profile"}); };
    let Ok(config) = read_exact_config(root) else { return json!({"status":"unavailable","scope":"viewer-owned-isolated-profile"}); };
    let status = match &choice {
        Some(choice) if config.as_deref() == Some(&choice.installed) => "applied",
        Some(choice) if config == choice.previous || config == choice.original => "interrupted",
        Some(_) => "changed",
        None if exact_own_values(config.as_deref()).is_some() => "ready",
        None => "changed",
    };
    let (model, tokens) = exact_own_values(config.as_deref()).unwrap_or_default();
    json!({"status":status,"applied":status=="applied","canRestore":choice.is_some() && status!="changed",
        "model":model,"configuredModel":model,"configured":tokens,"tokens":tokens,"scope":"viewer-owned-isolated-profile","profile":root})
}

fn update_cli(root: &Path, action: &str, payload: &Value) -> Result<Value, String> {
    let _lock = CLI_GATE.lock().map_err(|_| "cli-window-unavailable")?;
    let config_path = root.join("config.toml");
    let selection_path = root.join("viewer-window.json");
    let config = read_exact_config(root)?;
    let old = cli_choice(root)?;
    if old.as_ref().is_some_and(|old| config.as_deref() != Some(&old.installed) && config != old.previous && config != old.original) {
        return Err("cli-window-changed-externally".into());
    }
    if action == "restore-cli-window" {
        let Some(old) = old else { return Ok(cli_state(root)); };
        if let Some(original) = old.original {
            atomic_text(&config_path, &original).map_err(|_| "cli-window-restore")?;
        } else if config.is_some() {
            fs::remove_file(&config_path).map_err(|_| "cli-window-restore")?;
        }
        fs::remove_file(&selection_path).map_err(|_| "cli-window-restore-marker")?;
        return Ok(cli_state(root));
    }
    if exact_own_values(config.as_deref()).is_none() { return Err("cli-window-changed-externally".into()); }
    let requested = payload["model"].as_str().filter(|model| !model.is_empty());
    if !payload["model"].is_null() && payload["model"].as_str().is_none() || requested.is_some_and(|model| !model_id(model)) {
        return Err("cli-model-invalid".into());
    }
    let tokens = match payload["mode"].as_str() {
        Some("default") => None,
        Some("fixed" | "custom") => Some(payload["tokens"].as_u64().filter(|tokens| (1024..=10_000_000).contains(tokens)).ok_or("cli-window-invalid")?),
        Some("dynamic" | "max") => return Err("platform-window-unverified".into()),
        _ => return Err("cli-window-invalid".into()),
    };
    let mut config_text = String::from("# Viewer-managed isolated Codex CLI window preference.\n");
    if let Some(model) = requested { config_text.push_str(&format!("model = \"{model}\"\n")); }
    if let Some(tokens) = tokens { config_text.push_str(&format!("model_context_window = {tokens}\n")); }
    no_reparse(root).and_then(|_| fs::create_dir_all(root)).map_err(|_| "cli-window-path")?;
    let original = old.as_ref().map_or_else(|| config.clone(), |backup| backup.original.clone());
    let next = CliSelection { model: requested.map(str::to_owned), tokens, original, installed: config_text, previous: config };
    let backup_text = serde_json::to_string(&next).map_err(|_| "cli-window-invalid")?;
    atomic_text(&selection_path, &backup_text).map_err(|_| "cli-window-backup")?;
    if atomic_text(&config_path, &next.installed).is_err() {
        // Retain the journal to identify the prior configuration after an interrupted replacement.
        return Err("cli-window-write".into());
    }
    Ok(cli_state(root))
}

pub fn cli(action: &str, payload: &Value) -> Result<Value, String> { update_cli(&cli_root(), action, payload) }

pub fn cli_profile() -> Result<PathBuf,String> {
    let home = cli_root();
    if cli_state(&home)["status"] == "applied" { Ok(home) } else { Err("cli-window-not-applied".into()) }
}

pub fn config_state(identity: &Value) -> (Value, Value) {
    let cli = cli_state(&cli_root());
    let model = json!({"actual":identity["activity"]["model"],"provider":identity["activity"]["modelProvider"],
        "configured":cli["configured"],"configuredModel":cli["configuredModel"],"configuredSource":cli["scope"],
        "observed":identity["usage"]["contextWindow"],"observedSource":identity["activity"]["source"],
        "platformLimit":null});
    (model,cli)
}

pub fn cache(identity: &Value) -> Value {
    let input = identity["usage"]["inputTokens"].as_u64();
    let hits = identity["usage"]["cachedInputTokens"].as_u64();
    let percent = input.zip(hits).filter(|&(input,hits)| input > 0 && hits <= input).map(|(input,hits)| 100.0 * hits as f64 / input as f64);
    json!({"source":identity["activity"]["source"],"inputTokens":input,"cachedInputTokens":hits,
        "hitPercent":percent,"savingsUsd":identity["usage"]["cacheSavingsUsd"]})
}

pub fn recovery(identity: &Value) -> Value {
    let last = identity["activity"]["changes"].as_array().and_then(|changes| changes.iter().find(|change| change["kind"] == "compacted")).map(|change| &change["at"]);
    json!({"observedCompactions":identity["compactionRecords"],"lastCompactionAt":last,"source":identity["activity"]["source"],"hookInstalled":false})
}

pub fn diagnostics(connection: &Value, statistics: &Value) -> Value {
    let keys = ["version","backendVersion","aligned","state","status","host","hostState","hostVersion","source","binding","sampleMillis",
        "quotaSampleMillis","webviewVersion","lastError","surface","storeSupported"];
    let mut safe = serde_json::Map::new();
    for key in keys { safe.insert(key.to_owned(), connection[key].clone()); }
    // Keep exports independent from the caller's clipboard/UI values and scoped chat IDs.
    json!({"schema":1,"route":"windows-overlay","collectedAtUnixMs":unix_millis(),
        "connection":safe,"statistics":{"source":statistics["source"],"bytes":statistics["bytes"]},
        "capabilities":{"nativeSettings":false,"identity":"uia-rollout","hostWrite":false}})
}

pub fn export(report: &Value) -> Result<Value, String> {
    export_at(&runtime_root().join("exports"), report)
}

fn export_at(folder: &Path, report: &Value) -> Result<Value,String> {
    use std::io::Write;
    let path = folder.join(format!("diagnostics-{}-{}.json", unix_millis(), process::id()));
    no_reparse(&path).and_then(|_| fs::create_dir_all(folder)).map_err(|_| "diagnostics-export-path")?;
    let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&path).map_err(|_| "diagnostics-export-write")?;
    let bytes = serde_json::to_vec_pretty(report).map_err(|_| "diagnostics-export-format")?;
    if file.write_all(&bytes).and_then(|_| file.sync_all()).is_err() {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err("diagnostics-export-write".into());
    }
    Ok(json!({"path":path}))
}

fn proxy_enabled() -> Option<bool> {
    #[link(name="advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(root: isize, subkey: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut u32, size: *mut u32) -> u32;
    }
    let wide = |value: &str| value.encode_utf16().chain([0]).collect::<Vec<_>>();
    let subkey = wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let value = wide("ProxyEnable");
    let mut enabled = 0u32;
    let mut size = 4u32;
    let current_user = 0x8000_0001u32 as i32 as isize;
    let status = unsafe { RegGetValueW(current_user, subkey.as_ptr(), value.as_ptr(), 0x10, std::ptr::null_mut(), &mut enabled, &mut size) };
    match status {0 => Some(enabled != 0), 2 => Some(false), _ => None}
}

pub fn proxy() -> Value {
    let installed = proxy_enabled();
    let environment_configured = ["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY"].iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    json!({"status":if installed.is_some() { "settings-read" } else { "unavailable" },
        "configured":installed,"environmentConfigured":environment_configured,
        "source":"windows-manual-proxy","configurationReadAt":unix_millis()})
}

pub fn probe_proxy() -> Value {
    let began = std::time::Instant::now();
    let status = public_http_status();
    let result = match status {
        Some(401) => "authentication-required",
        Some(403) => "access-denied",
        Some(407) => "proxy-auth-required",
        Some(429) => "rate-limited",
        Some(500..=599) => "server-unavailable",
        Some(_) => "reachable",
        None => "unreachable",
    };
    json!({"status":result,"probeOrigin":"https://chatgpt.com/","networkTested":true,"testedAt":unix_millis(),
        "httpStatus":status,"elapsedMillis":began.elapsed().as_millis() as u64})
}

fn public_http_status() -> Option<u32> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    type Internet = *mut c_void;
    #[link(name="winhttp")]
    unsafe extern "system" {
        fn WinHttpOpen(agent: *const u16, access: u32, proxy: *const u16, bypass: *const u16, flags: u32) -> Internet;
        fn WinHttpConnect(session: Internet, host: *const u16, port: u16, flags: u32) -> Internet;
        fn WinHttpOpenRequest(connection: Internet, method: *const u16, path: *const u16, version: *const u16, referrer: *const u16, types: *const *const u16, flags: u32) -> Internet;
        fn WinHttpSetTimeouts(session: Internet, resolve: i32, connect: i32, send: i32, receive: i32) -> i32;
        fn WinHttpSetOption(handle: Internet, option: u32, buffer: *const c_void, length: u32) -> i32;
        fn WinHttpSendRequest(request: Internet, headers: *const u16, length: u32, optional: *const c_void, optional_length: u32, total_length: u32, context: usize) -> i32;
        fn WinHttpReceiveResponse(request: Internet, reserved: *mut c_void) -> i32;
        fn WinHttpQueryHeaders(request: Internet, level: u32, name: *const u16, buffer: *mut c_void, length: *mut u32, index: *mut u32) -> i32;
        fn WinHttpCloseHandle(handle: Internet) -> i32;
    }
    struct Handle(Internet);
    impl Handle {
        fn open(handle: Internet) -> Option<Self> { (!handle.is_null()).then_some(Self(handle)) }
    }
    impl Drop for Handle { fn drop(&mut self) { unsafe { WinHttpCloseHandle(self.0); } } }

    const AUTOMATIC_PROXY: u32 = 4;
    const SECURE: u32 = 0x80_0000;
    const DISABLE_FEATURE: u32 = 63;
    const DISABLE_COOKIES_REDIRECTS_AUTH: u32 = 1 | 2 | 4;
    const QUERY_NUMERIC_STATUS: u32 = 19 | 0x2000_0000;
    let wide = |value: &str| value.encode_utf16().chain([0]).collect::<Vec<_>>();
    let agent = wide("CodexContextViewer connectivity check");
    let host = wide("chatgpt.com");
    let head = wide("HEAD");
    let path = wide("/");
    unsafe {
        let session = Handle::open(WinHttpOpen(agent.as_ptr(), AUTOMATIC_PROXY,null(),null(),0))?;
        if WinHttpSetTimeouts(session.0,2000,2500,2500,2500) == 0 { return None; }
        let connection = Handle::open(WinHttpConnect(session.0,host.as_ptr(),443,0))?;
        let request = Handle::open(WinHttpOpenRequest(connection.0,head.as_ptr(),path.as_ptr(),null(),null(),null(),SECURE))?;
        if WinHttpSetOption(request.0,DISABLE_FEATURE,(&DISABLE_COOKIES_REDIRECTS_AUTH as *const u32).cast(),4) == 0
            || WinHttpSendRequest(request.0,null(),0,null(),0,0,0) == 0
            || WinHttpReceiveResponse(request.0,null_mut()) == 0 { return None; }
        let mut status = 0u32;
        let mut length = 4;
        let queried = WinHttpQueryHeaders(request.0,QUERY_NUMERIC_STATUS,null(),(&mut status as *mut u32).cast(),&mut length,null_mut());
        (queried != 0 && (100..=599).contains(&status)).then_some(status)
    }
}

pub fn release_notes() -> Option<PathBuf> {
    let owned = crate::PORTABLE_DATA.get().map(|_| {
        std::env::current_exe().ok().and_then(|exe|exe.parent().map(|directory| directory.join("Release-Notes.md")))
    }).unwrap_or_else(|| crate::source_root().map(|root| root.join("docs").join(format!("Release-Notes-{VERSION}.md"))))?;
    no_reparse(&owned).ok()?;
    owned.is_file().then_some(owned)
}

pub fn update_status() -> Value {
    let install = crate::PORTABLE_DATA.get().and_then(|data| data.parent());
    let installed = install.and_then(|root| optional_text(&root.join(".ccv-state.json")).ok().flatten())
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let channel = installed.as_ref().and_then(|state| state["channel"].as_str())
        .filter(|value| matches!(*value, "stable" | "preview"));
    let check = crate::PORTABLE_DATA.get().and_then(|data| optional_text(&data.join("update-available.json")).ok().flatten())
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).filter(|result| {
            channel.is_some() && matches!(result["status"].as_str(), Some("checked" | "unavailable"))
                && result["channel"].as_str() == channel
        });
    let candidate = check.as_ref().and_then(|result| result["candidate"].as_str())
        .filter(|value| value.len() <= 32 && value.chars().all(|character| character.is_ascii_digit() || character == '.'));
    let checked_at = check.as_ref().map(|result| &result["checkedAt"]).filter(|value| {
        value.is_number() || value.as_str().is_some_and(crate::collectors::valid_timestamp)
    });
    let autostart = install.map(|root| root.join("AutoStart.ps1"))
        .is_some_and(|script| no_reparse(&script).is_ok() && script.is_file());
    json!({"version":VERSION,"channel":channel,"source":"local-package","status":"manual-package",
        "checkStatus":check.as_ref().map(|data| &data["status"]),"available":check.as_ref().and_then(|data| data["available"].as_bool()),
        "candidate":candidate,"checkedAt":checked_at,"releaseNotesAvailable":release_notes().is_some(),
        "autostartAvailable":autostart})
}

pub fn open_diagnostics_folder() -> Result<(),String> {
    let folder = runtime_root().join("exports");
    no_reparse(&folder).and_then(|_| fs::create_dir_all(&folder)).map_err(|_| "diagnostics-export-path")?;
    open_path(folder.as_os_str()).map_err(|_| "diagnostics-folder-unavailable".into())
}

pub fn open_official(target: &str) -> Result<(),String> {
    let notes;
    let uri = match target {
        "account" => std::ffi::OsStr::new("https://chatgpt.com/"),
        "codex-settings" => std::ffi::OsStr::new("codex://settings"),
        "proxy-settings" => std::ffi::OsStr::new("ms-settings:network-proxy"),
        "instruction-docs" => std::ffi::OsStr::new("https://learn.chatgpt.com/docs/guides/agents-md"),
        "hooks-docs" => std::ffi::OsStr::new("https://learn.chatgpt.com/docs/hooks"),
        "release-notes" => {
            notes = release_notes().ok_or("release-notes-unavailable")?;
            notes.as_os_str()
        }
        _ => return Err("unknown-official-entry".into())
    };
    open_path(uri).map_err(|_| "official-entry-unavailable".into())
}

fn open_path(path: &std::ffi::OsStr) -> Result<(),()> {
    #[link(name="shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(hwnd: isize, verb: *const u16, file: *const u16, parameters: *const u16, directory: *const u16, show: i32) -> isize;
    }
    use std::os::windows::ffi::OsStrExt;
    let verb = "open\0".encode_utf16().collect::<Vec<_>>();
    let wide = path.encode_wide().chain([0]).collect::<Vec<_>>();
    let status = unsafe { ShellExecuteW(0, verb.as_ptr(), wide.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    if status > 32 { Ok(()) } else { Err(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_validate_without_unbounded_or_arbitrary_values() {
        assert!(valid_patch(&defaults()));
        assert!(!valid_patch(&json!({"windowPreferences":{"scope":"model","global":{"mode":"default"},"models":{"../bad":{"mode":"fixed","tokens":131072}}}})));
        assert!(!valid_patch(&json!({"quotaReminder":{"enabled":true,"period":"short","remaining":100}})));
        assert!(!valid_patch(&json!({"configPath":"C:/not-a-viewer-setting"})));
    }

    #[test]
    fn diagnostics_omit_scope_identifiers_and_cache_uses_validated_counters() {
        let report = diagnostics(&json!({"version":VERSION,"threadId":"private-id","raw":"private-message","sampleMillis":42}),
            &json!({"bytes":123,"source":"viewer-memory","path":"private-path"}));
        assert_eq!(report["connection"]["sampleMillis"],42);
        assert!(!report.to_string().contains("private"));
        assert_eq!(cache(&json!({"usage":{"inputTokens":800,"cachedInputTokens":200}}))["hitPercent"],25.0);
        assert!(cache(&json!({"usage":{"inputTokens":800,"cachedInputTokens":801}}))["hitPercent"].is_null());
    }

    #[test]
    fn diagnostics_export_reopens_redacted_json_in_a_viewer_owned_folder() {
        let directory = runtime_root().join("m1-build-tmp").join(format!("m4-diag-{}-{}",process::id(),unix_millis()));
        let report = diagnostics(&json!({"version":VERSION,"threadId":"private-id","sampleMillis":42}),
            &json!({"bytes":123,"source":"viewer-memory","path":"private-path"}));
        let output = export_at(&directory,&report).unwrap();
        let path = PathBuf::from(output["path"].as_str().unwrap());
        assert_eq!(path.parent(),Some(directory.as_path()));
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("private"));
        assert_eq!(serde_json::from_str::<Value>(&raw).unwrap(),report);
        fs::remove_file(path).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn quota_threshold_rejects_ambiguous_stale_and_missing_snapshots() {
        let pref = json!({"enabled":true,"period":"week","remaining":20});
        let sampled = "2026-12-01T00:00:00Z";
        let now = crate::collectors::unix_seconds(sampled).unwrap() + 30;
        let reset = now + 7_200;
        let window = json!({"cycle":"week","usedPercent":85,"resetsAt":reset,"sampledAt":sampled});
        assert_eq!(threshold(&json!({"sourceStatus":"observed","windows":[window.clone()]}), &pref, now), Some(QuotaReminder {pool:None, remaining:15.0, reset}));
        assert!(threshold(&json!({"sourceStatus":"observed","windows":[window.clone()]}), &pref, now + 960).is_none());
        let mut expired = window.clone();
        let mut undated = window.clone();
        undated["sampledAt"] = Value::Null;
        assert!(threshold(&json!({"sourceStatus":"observed","sampledAt":sampled,"windows":[undated]}), &pref, now).is_none());
        expired["resetsAt"] = json!(now);
        assert!(threshold(&json!({"sourceStatus":"observed","windows":[expired]}), &pref, now).is_none());
        assert!(threshold(&json!({"sourceStatus":"stale","windows":[window.clone()]}), &pref, now).is_none());
        assert!(threshold(&json!({"sourceStatus":"observed","windows":[window.clone(),window.clone()]}), &pref, now).is_none());
        let mut first = window.clone();
        first["pool"] = json!("main");
        let mut second = window;
        second["pool"] = json!("extra");
        second["usedPercent"] = json!(95);
        assert_eq!(threshold(&json!({"sourceStatus":"observed","windows":[first,second]}), &pref, now),
            Some(QuotaReminder {pool:Some("extra"), remaining:5.0, reset}));
        let raised = json!({"enabled":true,"period":"week","remaining":4});
        assert!(threshold(&json!({"sourceStatus":"observed","windows":[{"cycle":"week","usedPercent":95,"resetsAt":reset,"sampledAt":sampled,"pool":"extra"}]}),
            &raised, now).is_none());
    }

    #[test]
    fn isolated_cli_preserves_original_and_refuses_unknown_platform_limit() {
        let directory = runtime_root().join("m1-build-tmp").join(format!("m4-cli-{}-{}",process::id(),unix_millis()));
        no_reparse(&directory).unwrap();
        fs::create_dir_all(&directory).unwrap();
        let config = directory.join("config.toml");
        let original = "# user formatting\r\nmodel = \"gpt-test\"\r\n";
        fs::write(&config,original).unwrap();
        let first = update_cli(&directory,"apply-cli-window",&json!({"model":"gpt-test","mode":"fixed","tokens":131072})).unwrap();
        assert_eq!(first["configured"],131072);
        assert!(update_cli(&directory,"apply-cli-window",&json!({"model":"gpt-test","mode":"dynamic"})).is_err());
        update_cli(&directory,"apply-cli-window",&json!({"model":"gpt-other","mode":"default"})).unwrap();
        update_cli(&directory,"restore-cli-window",&Value::Null).unwrap();
        assert_eq!(fs::read(&config).unwrap(), original.as_bytes());
        fs::remove_file(config).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}

