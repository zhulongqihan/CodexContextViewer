use crate::collectors::{parse_reference, unix_millis, unix_seconds, Collector, SessionSnapshot};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fs;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const HELP: &str = "Codex Context Viewer CLI\n\n  statusline [--thread ID] [--json]\n  install-cli | status-cli | restore-cli [--profile PATH] [--json]\n  usage [--period day|week|month|all] [--account ID|unassigned] [--model MODEL] [--source desktop|cli] [--json]\n  monitor [--thread ID,ID] [--cwd PATH] [--interval MS] [--once] [--compact] [--json]\n  dashboard [--port PORT] [--no-open]\n\nExamples:\n  ViewerCLI.cmd usage --period week --json\n  ViewerCLI.cmd monitor --once --compact\n  ViewerCLI.cmd dashboard --port 0 --no-open\n\nUsage days use UTC: day = today, week = last 7 days, month = last 30 days.\nLong reads report progress on stderr. --json writes only JSON to stdout.\nStatus-line install and restore use a Viewer-managed profile.";

struct Options {
    values: BTreeMap<String, String>,
    flags: BTreeSet<String>,
}

impl Options {
    fn parse(args: &[String], keys: &[&str], flags: &[&str]) -> Result<Self, Box<dyn Error>> {
        let mut result = Self { values: BTreeMap::new(), flags: BTreeSet::new() };
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if keys.contains(&arg.as_str()) && !result.values.contains_key(arg) {
                let value = args.next().filter(|value| !value.starts_with("--") && !value.is_empty()).ok_or("expected option value")?;
                result.values.insert(arg.clone(), value.clone());
            } else if !flags.contains(&arg.as_str()) || !result.flags.insert(arg.clone()) {
                return Err("unknown or repeated CLI option".into());
            }
        }
        Ok(result)
    }
    fn get(&self, key: &str) -> Option<&str> { self.values.get(key).map(String::as_str) }
    fn has(&self, key: &str) -> bool { self.flags.contains(key) }
}

fn data_root() -> io::Result<PathBuf> {
    let root = crate::default_rollout_root()?.ok_or_else(|| io::Error::other("rollout collection disabled or unavailable"))?;
    crate::no_reparse(&root)?;
    Ok(root)
}

fn collect(ids: &[String], show_progress: bool) -> io::Result<Collector> {
    let root = data_root()?;
    let mut reader = if ids.is_empty() { Collector::open_live(root)? } else { Collector::with_allowed_ids(root, ids)? };
    let began = Instant::now();
    let mut prior = None;
    let mut idle = 0;
    let mut next_notice = Duration::from_millis(850);
    loop {
        refresh(&mut reader)?;
        let elapsed = began.elapsed();
        if reader.coverage_complete() || elapsed >= Duration::from_secs(20) { break; }
        if show_progress && elapsed >= next_notice {
            eprintln!("Reading local sessions ({} indexed, {} discovered)…",
                reader.diagnostics().indexed_sessions, reader.candidate_count());
            next_notice = elapsed + Duration::from_secs(2);
        }
        let revision = reader.catalog_revision();
        idle = if prior == Some(revision) { idle + 1 } else { 0 };
        if idle >= 4 { break; }
        prior = Some(revision);
    }
    Ok(reader)
}

fn refresh(reader: &mut Collector) -> io::Result<()> {
    reader.refresh()?;
    let keys = reader.sessions().map(|chat| chat.thread_id.clone()).collect::<Vec<_>>();
    for id in keys { drop(reader.take_messages(&id)); }
    Ok(())
}

fn thread_ids(value: Option<&str>) -> Result<Vec<String>, Box<dyn Error>> {
    let Some(value) = value else { return Ok(Vec::new()); };
    let ids = value.split(',').map(|part| parse_reference(part).ok_or("expected an official session id or Codex deep link"))
        .collect::<Result<BTreeSet<_>, _>>()?;
    if ids.len() > 50 { return Err("at most 50 monitored chats".into()); }
    Ok(ids.into_iter().collect())
}

fn print_value(data: &Value) -> Result<(), Box<dyn Error>> {
    serde_json::to_writer(io::stdout().lock(), data)?;
    println!();
    Ok(())
}

fn timeline_key(chat: &SessionSnapshot) -> u64 {
    chat.activity.sampled_at.as_deref().or(chat.sampled_at.as_deref()).and_then(unix_seconds).unwrap_or(0)
}

fn chat_value(chat: &SessionSnapshot) -> Value {
    let context_percent = chat.context_tokens.zip(chat.context_window).filter(|(_, limit)| *limit != 0)
        .map(|(used, limit)| 100.0 * used as f64 / limit as f64);
    let project = chat.activity.cwd.as_deref().and_then(|cwd| Path::new(cwd).file_name()).and_then(|name| name.to_str());
    json!({"threadId": chat.thread_id, "project": project, "source":chat.activity.session_source,
        "sampledAt": chat.sampled_at.as_ref().or(chat.activity.sampled_at.as_ref()), "model":chat.activity.model,
        "contextTokens":chat.context_tokens, "contextWindow":chat.context_window, "contextPercent":context_percent,
        "totalTokens":chat.total_tokens, "inputTokens":chat.input_tokens,
        "cachedInputTokens":chat.cached_input_tokens, "outputTokens":chat.output_tokens,
        "estimatedUsd":chat.activity.totals.estimated_usd,
        "running":!chat.activity.inflight.is_empty(), "speed":chat.activity.speed, "quota":chat.quota})
}

fn compact(value: &Value) -> String {
    let name = value["model"].as_str().unwrap_or("?");
    let context = value["contextPercent"].as_f64().map_or_else(|| "—".to_owned(), |p| format!("{p:.0}%"));
    let tokens = value["totalTokens"].as_u64().map_or_else(|| "—".to_owned(), |count| count.to_string());
    let speed = value["speed"]["tokensPerSecond"].as_f64().map_or_else(|| "—".to_owned(), |n| format!("{n:.1}"));
    format!("{name} · CTX {context} · {tokens} Token · {speed} Token/s")
}

fn statusline(opts: Options) -> Result<(), Box<dyn Error>> {
    let ids = thread_ids(opts.get("--thread"))?;
    if ids.len() > 1 { return Err("statusline accepts one chat".into()); }
    let reader = collect(&ids,false)?;
    let chat = ids.first().and_then(|id| reader.session(id)).or_else(|| {
        ids.is_empty().then(|| reader.sessions().filter(|chat| chat.activity.session_source == "cli").max_by_key(|chat| timeline_key(chat))).flatten()
    });
    let value = chat.map_or_else(|| json!({"status":"unknown"}), chat_value);
    if opts.has("--json") { print_value(&value) } else { println!("{}", compact(&value)); Ok(()) }
}

fn monitor(opts: Options) -> Result<(), Box<dyn Error>> {
    let ids = thread_ids(opts.get("--thread"))?;
    let wanted = opts.get("--cwd").map(Path::new);
    if wanted.is_some_and(|path| !path.is_absolute()) { return Err("monitor cwd must be absolute".into()); }
    let interval = opts.get("--interval").unwrap_or("1500").parse::<u64>()?;
    if !(200..=60_000).contains(&interval) { return Err("monitor interval must be 200–60000 ms".into()); }
    let mut reader = collect(&ids,true)?;
    loop {
        let mut chats = reader.sessions().filter(|chat| (ids.is_empty() || ids.contains(&chat.thread_id))
            && wanted.is_none_or(|path| chat.activity.cwd.as_deref().is_some_and(|cwd| Path::new(cwd).as_os_str().eq_ignore_ascii_case(path.as_os_str()))))
            .collect::<Vec<_>>();
        chats.sort_by_key(|chat| std::cmp::Reverse(timeline_key(chat)));
        let rows = chats.into_iter().take(50).map(chat_value).collect::<Vec<_>>();
        if opts.has("--json") {
            print_value(&json!({"source":"rollout", "atMillis":unix_millis(), "coverage":coverage(&reader), "sessions":rows}))?;
        } else if rows.is_empty() { println!("暂无可验证会话"); }
        else { for row in &rows {
            if opts.has("--compact") { println!("{}", compact(row)); }
            else { println!("{} · {} · {}", row["threadId"].as_str().unwrap_or("—"), row["project"].as_str().unwrap_or("—"), compact(row)); }
        }}
        if opts.has("--once") { return Ok(()); }
        thread::sleep(Duration::from_millis(interval));
        refresh(&mut reader)?;
    }
}

fn coverage(reader: &Collector) -> &'static str { if reader.coverage_complete() { "complete" } else { "partial" } }

fn usage(opts: Options) -> Result<(), Box<dyn Error>> {
    let period = opts.get("--period").unwrap_or("all");
    let days = match period { "day" => 1, "week" => 7, "month" => 30, "all" => 0, _ => return Err("unrecognized usage period".into()) };
    let source = opts.get("--source");
    if source.is_some_and(|key| !matches!(key, "cli"|"desktop")) { return Err("unrecognized request source".into()); }
    let end = unix_millis() / 1000;
    let since_day = if days == 0 { 0 } else { (end / 86400).saturating_sub(days - 1) };
    let reader = collect(&[],true)?;
    let mut sums = BTreeMap::<&str, u64>::new();
    let mut cost = None;
    let mut used_buckets = 0u64;
    let data = reader.local_analytics();
    if let Some(buckets) = data["days"].as_array() {
        for bucket in buckets {
            let day = bucket["date"].as_str().and_then(|date| unix_seconds(&format!("{date}T00:00:00Z"))).map(|time| time / 86400);
            if day.is_none_or(|day| day < since_day) || source.is_some_and(|source| bucket["source"] != source)
                || opts.get("--model").is_some_and(|model| bucket["model"] != model)
                || opts.get("--account").is_some_and(|id| if id == "unassigned" { !bucket["accountId"].is_null() } else { bucket["accountId"] != id }) { continue; }
            let stats = &bucket["totals"];
            for field in ["requests","inputTokens","cachedInputTokens","outputTokens","totalTokens","pricedRequests","unpricedRequests"] {
                if let Some(value) = stats[field].as_u64() {
                    let prior = sums.entry(field).or_default();
                    *prior = prior.saturating_add(value);
                }
            }
            if let Some(value) = stats["estimatedUsd"].as_f64().filter(|value| value.is_finite()) { cost = Some(cost.unwrap_or(0.0) + value); }
            used_buckets += 1;
        }
    }
    if sums.is_empty() { sums.insert("requests", 0); }
    let value = json!({"source":"rollout", "coverage":data["coverage"], "period":period, "timezone":"UTC",
        "sinceDayUtc":(days != 0).then_some(since_day), "buckets":used_buckets, "account":opts.get("--account"),
        "model":opts.get("--model"), "sourceFilter":source, "totals":sums, "estimatedUsd":cost});
    if opts.has("--json") { print_value(&value) }
    else { println!("{} · {} 个请求 · {} Token", period, value["totals"]["requests"], value["totals"]["totalTokens"].as_u64().map_or_else(|| "—".to_owned(), |n| n.to_string())); Ok(()) }
}

const TUI_ITEMS: [&str; 3] = ["model", "context-remaining", "git-branch"];

fn profile_path(value: Option<&str>) -> io::Result<PathBuf> {
    let root = crate::runtime_root().join("cli");
    let path = value.map(PathBuf::from).unwrap_or_else(|| root.join("codex-home"));
    if !path.is_absolute() || path == root || !path.starts_with(&root) || path.components().any(|part| part == Component::ParentDir) {
        return Err(io::Error::other("expected a profile below the Viewer CLI directory"));
    }
    crate::no_reparse(&path)?;
    Ok(path)
}

pub(crate) fn optional_text(path: &Path) -> io::Result<Option<String>> {
    crate::no_reparse(path)?;
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= 256 * 1024 => fs::read_to_string(path).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(_) => Err(io::Error::other("configuration is too large or is not a file")),
        Err(error) => Err(error),
    }
}

pub(crate) fn atomic_text(path: &Path, text: &str) -> io::Result<()> {
    let file = path.with_extension(format!("ccv-{}.tmp", std::process::id()));
    crate::no_reparse(path)?;
    crate::no_reparse(&file)?;
    let mut temp = fs::OpenOptions::new().create_new(true).write(true).open(&file)?;
    let put = temp.write_all(text.as_bytes()).and_then(|_| temp.sync_all());
    drop(temp);
    if let Err(error) = put.and_then(|_| fs::rename(&file, path)) { let _ = fs::remove_file(&file); return Err(error); }
    Ok(())
}

fn profile_status(command: &str, opts: Options) -> Result<(), Box<dyn Error>> {
    use toml_edit::{Array, DocumentMut, Item, Value as Toml};
    let home = profile_path(opts.get("--profile"))?;
    let config = home.join("config.toml");
    let backup = home.join("viewer-statusline-backup.json");
    let current = optional_text(&config)?;
    let backup_text = optional_text(&backup)?;
    let saved = backup_text.as_deref().map(serde_json::from_str::<Value>).transpose()?;
    let installed = saved.as_ref().and_then(|backup| backup["installed"].as_str()).zip(current.as_deref()).is_some_and(|(a,b)| a == b);
    match command {
        "install-cli" if !installed => {
            if saved.is_some() { return Err("isolated configuration changed; existing backup preserved".into()); }
            let mut toml = current.as_deref().unwrap_or_default().parse::<DocumentMut>().map_err(|_| "invalid isolated TOML")?;
            if toml.as_table().get("tui").is_some_and(|item| !item.is_table_like()) { return Err("isolated tui configuration must be a table".into()); }
            let values = TUI_ITEMS.into_iter().collect::<Array>();
            toml["tui"]["status_line"] = Item::Value(Toml::Array(values));
            let updated = toml.to_string();
            fs::create_dir_all(&home)?;
            crate::no_reparse(&home)?;
            atomic_text(&backup, &json!({"original":current,"installed":updated}).to_string())?;
            if let Err(error) = atomic_text(&config, &updated) { let _ = fs::remove_file(&backup); return Err(error.into()); }
        }
        "restore-cli" if installed => {
            if let Some(original) = saved.as_ref().and_then(|value| value["original"].as_str()) { atomic_text(&config, original)?; }
            else { fs::remove_file(&config)?; }
            fs::remove_file(&backup)?;
        }
        "restore-cli" if saved.is_some() => return Err("isolated configuration changed; existing backup preserved".into()),
        _ => {}
    }
    let enabled = command == "install-cli" || (command != "restore-cli" && installed);
    let result = json!({"scope":"viewer-owned-isolated-profile", "codexHome":home, "installed":enabled,
        "modifiedOutside":false, "items":if enabled { TUI_ITEMS.as_slice() } else { &[] }});
    if opts.has("--json") { print_value(&result) } else { println!("{}", serde_json::to_string_pretty(&result)?); Ok(()) }
}

#[link(name = "bcrypt")]
unsafe extern "system" { fn BCryptGenRandom(handle: isize, buffer: *mut u8, size: u32, flags: u32) -> i32; }

fn random_path() -> io::Result<String> {
    let mut data = [0u8; 16];
    if unsafe { BCryptGenRandom(0, data.as_mut_ptr(), data.len() as u32, 2) } != 0 { return Err(io::Error::other("random source unavailable")); }
    Ok(data.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[link(name = "shell32")]
unsafe extern "system" { fn ShellExecuteW(hwnd: isize, verb: *const u16, file: *const u16, parameters: *const u16, directory: *const u16, show: i32) -> isize; }

pub fn open_browser(url: &str) -> Result<(), String> {
    let (port, path) = url.strip_prefix("http://127.0.0.1:").and_then(|rest| rest.split_once("/viewer/"))
        .ok_or_else(|| "invalid-local-url".to_owned())?;
    if port.parse::<u16>().ok().filter(|n| *n > 0).is_none()
        || path.len() != 33 || !path.ends_with('/') || !path.as_bytes()[..32].iter().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid-local-url".into());
    }
    let verb = "open\0".encode_utf16().collect::<Vec<_>>();
    let wide = url.encode_utf16().chain([0]).collect::<Vec<_>>();
    let result = unsafe { ShellExecuteW(0, verb.as_ptr(), wide.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    if result <= 32 { Err("browser-open-failed".into()) } else { Ok(()) }
}

struct Board { url: String, worker: JoinHandle<()> }

#[derive(Default)]
struct DashboardCache {
    reader: Option<Collector>,
    body: Vec<u8>,
    refreshed_at: Option<Instant>,
}

impl DashboardCache {
    fn snapshot(&mut self, root: &Path) -> io::Result<&[u8]> {
        if self.refreshed_at.is_none_or(|at| at.elapsed() >= Duration::from_secs(2)) {
            if self.reader.is_none() {
                self.reader = Collector::open_live(root.to_owned()).ok();
            }
            let mut data = json!({"source":"rollout", "coverage":"unavailable"});
            if let Some(reader) = &mut self.reader {
                if refresh(reader).is_ok() {
                    data = reader.dashboard_analytics();
                    data["refreshedAtMillis"] = json!(unix_millis());
                }
            }
            self.body = serde_json::to_vec(&data).map_err(io::Error::other)?;
            self.refreshed_at = Some(Instant::now());
        }
        Ok(&self.body)
    }
}

fn start_board(port: u16) -> io::Result<Board> {
    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))?;
    let authority = listener.local_addr()?.to_string();
    let base = format!("/viewer/{}/", random_path()?);
    let url = format!("http://{authority}{base}");
    let root = data_root()?;
    let worker = thread::spawn(move || {
        let mut cache = DashboardCache::default();
        for stream in listener.incoming().flatten() {
            let cache = &mut cache;
            let root = &root;
            let _ = handle_request(stream, &authority, &base, move || cache.snapshot(root));
        }
    });
    Ok(Board { url, worker })
}

fn handle_request<'a>(mut stream: TcpStream, authority: &str, base: &str, data: impl FnOnce() -> io::Result<&'a [u8]>) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(600)))?;
    stream.set_write_timeout(Some(Duration::from_millis(600)))?;
    let began = Instant::now();
    let mut raw = Vec::new();
    let mut next = [0u8; 1024];
    while !raw.windows(4).any(|part| part == b"\r\n\r\n") {
        if raw.len() >= 8192 || began.elapsed() >= Duration::from_secs(1) { return Ok(()); }
        let read = stream.read(&mut next)?;
        if read == 0 { return Ok(()); }
        raw.extend_from_slice(&next[..read]);
    }
    let request = std::str::from_utf8(&raw).unwrap_or_default();
    let mut lines = request.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let method = first.next();
    let path = first.next().and_then(|path| path.strip_prefix(base));
    let headers = lines.take_while(|line| !line.is_empty()).filter_map(|line| line.split_once(':')).collect::<Vec<_>>();
    let mut hosts = headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case("Host"));
    let host = hosts.next().is_some_and(|(_, value)| value.trim() == authority) && hosts.next().is_none();
    let expected_origin = format!("http://{authority}");
    let origin_ok = headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case("Origin"))
        .all(|(_, value)| value.trim() == expected_origin)
        && !headers.iter().any(|(key, value)| key.eq_ignore_ascii_case("Sec-Fetch-Site") && value.trim() == "cross-site");
    let (code, kind, body) = match (method, path, host, origin_ok) {
        (Some("GET"), Some(""), true, true) => ("200 OK", "text/html; charset=utf-8", include_bytes!("../../m1-view/loopback.html").as_slice()),
        (Some("GET"), Some("loopback.mjs"), true, true) => ("200 OK", "text/javascript; charset=utf-8", include_bytes!("../../m1-view/loopback.mjs").as_slice()),
        (Some("GET"), Some("loopback.css"), true, true) => ("200 OK", "text/css; charset=utf-8", include_bytes!("../../m1-view/loopback.css").as_slice()),
        (Some("GET"), Some("api"), true, true) => ("200 OK", "application/json; charset=utf-8", data()?),
        _ => ("404 Not Found", "text/plain; charset=utf-8", b"Not found".as_slice()),
    };
    write!(stream, "HTTP/1.1 {code}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'\r\n\r\n", body.len())?;
    stream.write_all(body)
}

pub fn open_local_dashboard() -> Result<(), String> {
    static BOARD: OnceLock<Mutex<Option<Board>>> = OnceLock::new();
    let mut board = BOARD.get_or_init(|| Mutex::new(None)).lock().map_err(|_| "dashboard-unavailable".to_owned())?;
    if board.as_ref().is_none_or(|server| server.worker.is_finished()) {
        *board = Some(start_board(0).map_err(|_| "dashboard-start-failed".to_owned())?);
    }
    open_browser(&board.as_ref().expect("board registered").url)
}

pub fn run(args: &[String]) -> Result<(), Box<dyn Error>> {
    let Some(command) = args.first().map(String::as_str) else { println!("{HELP}"); return Ok(()); };
    let args = &args[1..];
    match command {
        "help" | "--help" => { println!("{HELP}"); Ok(()) }
        "statusline" => statusline(Options::parse(args, &["--thread"], &["--json"])?),
        "install-cli" | "status-cli" | "restore-cli" => profile_status(command, Options::parse(args, &["--profile"], &["--json"])?),
        "usage" => usage(Options::parse(args, &["--period","--account","--model","--source"], &["--json"])?),
        "monitor" => monitor(Options::parse(args, &["--thread","--cwd","--interval"], &["--once","--compact","--json"])?),
        "dashboard" => {
            let opts = Options::parse(args, &["--port"], &["--no-open"])?;
            let board = start_board(opts.get("--port").unwrap_or("0").parse()?)?;
            print_value(&json!({"url":board.url,"listen":"127.0.0.1"}))?;
            if !opts.has("--no-open") { open_browser(&board.url)?; }
            board.worker.join().map_err(|_| "dashboard stopped unexpectedly".into())
        }
        _ => Err("unknown CLI command; see --m3-cli help".into()),
    }
}
