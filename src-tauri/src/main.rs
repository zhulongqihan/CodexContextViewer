mod collectors;
mod daily;
mod dev_paths;
mod fixture;
mod host;
mod m3_cli;
mod m3_settings;
mod release_settings;
mod services;
mod shell;
mod workbench_store;

use serde_json::{json, Value};
use dev_paths::no_reparse;
use std::error::Error;
use std::fs;
use std::io;
use std::mem::{size_of, zeroed};
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

static PORTABLE_DATA: OnceLock<PathBuf> = OnceLock::new();
static DEVELOPMENT_ROOT: OnceLock<PathBuf> = OnceLock::new();
static SOURCE_ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();

fn runtime_root() -> &'static Path {
    PORTABLE_DATA.get().unwrap_or_else(|| DEVELOPMENT_ROOT.get_or_init(|| {
        dev_paths::development_runtime_root().expect("valid Viewer runtime root")
    }))
}

fn source_root() -> Option<&'static Path> {
    if PORTABLE_DATA.get().is_some() { return None }
    SOURCE_ROOT.get_or_init(|| {
        let valid = |path: &Path| {
            let manifest = path.join("src-tauri").join("Cargo.toml");
            dev_paths::absolute_directory(path) && dev_paths::outside_user_store(path)
                && no_reparse(&manifest).is_ok() && manifest.is_file()
        };
        if let Some(path) = std::env::var_os("CCV_SOURCE_ROOT").map(PathBuf::from) {
            return valid(&path).then_some(path);
        }
        [std::env::current_dir().ok(), std::env::current_exe().ok()]
            .into_iter().flatten()
            .find_map(|path| path.ancestors().find(|dir| valid(dir)).map(Path::to_path_buf))
    }).as_deref()
}

fn rollouts_disabled() -> bool {
    std::env::var_os("CCV_DISABLE_ROLLOUTS").is_some_and(|value| value == "1")
}

fn synthetic_rollout_root() -> io::Result<Option<PathBuf>> {
    let configured = dev_paths::fixture_storage_root(runtime_root())?;
    if let Some(path) = &configured {
        no_reparse(path)?;
        if !path.is_dir() { return Err(io::Error::other("synthetic-store-directory-unavailable")); }
    }
    Ok(configured)
}

fn profile_rollout_root() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join(".codex"))
        .filter(|path| dev_paths::absolute_directory(path))
}

fn default_rollout_root() -> io::Result<Option<PathBuf>> {
    if rollouts_disabled() { return Ok(None) }
    Ok(synthetic_rollout_root()?.or_else(profile_rollout_root))
}

fn portable_data(root: &Path, executable: &Path) -> io::Result<PathBuf> {
    if !root.is_absolute() || root.parent().is_none() || root.components().any(|part| part == Component::ParentDir) {
        return Err(io::Error::other("invalid-portable-root"));
    }
    let executable_version = executable.parent().filter(|directory| {
        directory.parent().and_then(Path::file_name).is_some_and(|name| name == "versions")
    }).ok_or_else(|| io::Error::other("invalid-portable-executable"))?;
    let versions = root.join("versions");
    if executable_version.parent() != Some(versions.as_path()) || executable.file_name().is_none_or(|name| name != "ccv-host.exe") {
        return Err(io::Error::other("portable-executable-outside-installation"));
    }
    let marker = root.join(".ccv-install.json");
    no_reparse(&marker)?;
    no_reparse(executable)?;
    if !fs::metadata(&marker).is_ok_and(|file| file.is_file() && file.len() <= 4096) {
        return Err(io::Error::other("portable-install-marker-missing"));
    }
    let identity: Value = serde_json::from_slice(&fs::read(&marker)?).map_err(io::Error::other)?;
    if identity["schema"] != 1 || identity["product"] != "local.ccv.context-viewer" {
        return Err(io::Error::other("invalid-portable-install-marker"));
    }
    let path = root.join("data");
    no_reparse(&path)?;
    Ok(path)
}

struct Arguments {
    mode: shell::Mode,
    run: PathBuf,
    handles: Vec<isize>,
    deadline: Option<u64>,
    data_root: Option<PathBuf>,
    identity_worker: Option<PathBuf>,
    worker: bool,
    force_after_ready: bool,
}

fn parse(args: &[String]) -> Result<Arguments, String> {
    let mut mode = None;
    let mut run = None;
    let mut handles = Vec::new();
    let mut deadline = None;
    let mut data_root = None;
    let mut identity_worker = None;
    let mut worker = false;
    let mut force_after_ready = false;
    let mut input = args.iter();
    while let Some(arg) = input.next() {
        match arg.as_str() {
            "--standalone" => mode = Some(shell::Mode::Standalone),
            "--fixture" => mode = Some(shell::Mode::Fixture),
            "--follow" => mode = Some(shell::Mode::Follow),
            "--daily" => mode = Some(shell::Mode::Daily),
            "--worker" => worker = true,
            "--force-after-ready" => force_after_ready = true,
            "--run-root" => run = input.next().map(PathBuf::from),
            "--data-root" => data_root = input.next().map(PathBuf::from),
            "--identity-worker" => identity_worker = input.next().map(PathBuf::from),
            "--deadline-ms" => {
                deadline = input.next().and_then(|value| value.parse::<u64>().ok())
                    .filter(|ms| (1000..=900000).contains(ms));
                if deadline.is_none() { return Err("invalid deadline".into()); }
            }
            "--host" => {
                let hex = input.next().and_then(|value| value.strip_prefix("0x"))
                    .and_then(|value| isize::from_str_radix(value, 16).ok())
                    .filter(|&hwnd| hwnd > 0 && !handles.contains(&hwnd)).ok_or("invalid or duplicate host HWND")?;
                handles.push(hex);
                if handles.len() > 2 { return Err("at most two explicit sample windows".into()); }
            }
            _ => return Err("unknown gate argument".into()),
        }
    }
    let mode = mode.ok_or("specify --daily, --standalone, --fixture or --follow")?;
    if mode == shell::Mode::Daily {
        if !handles.is_empty() || data_root.is_some() || identity_worker.is_some() || deadline.is_some() {
            return Err("daily mode discovers its own host and store".into());
        }
        data_root = default_rollout_root().map_err(|error| error.to_string())?;
        let staged = runtime_root().join("daily").join("builds");
        let executable = std::env::current_exe().map_err(|error| error.to_string())?;
        let companion = executable.parent().filter(|path| path.parent() == Some(staged.as_path()));
        let helper_dir = if PORTABLE_DATA.get().is_some() {
            executable.parent().ok_or("portable-binary-directory")?.to_owned()
        } else { companion.map(Path::to_path_buf).unwrap_or_else(|| runtime_root().join("build")) };
        identity_worker = Some(helper_dir.join("ContextViewer.Identity.exe"));
    } else if mode == shell::Mode::Follow {
        if rollouts_disabled() {
            data_root = None;
        } else if let (Some(requested), Some(synthetic)) = (&data_root, synthetic_rollout_root().map_err(|error| error.to_string())?) {
            if !requested.as_os_str().eq_ignore_ascii_case(synthetic.as_os_str()) {
                return Err("follow storage must match the synthetic store while testing".into());
            }
        }
    }
    if !matches!(mode, shell::Mode::Follow | shell::Mode::Daily) && (!handles.is_empty() || data_root.is_some() || identity_worker.is_some()) {
        return Err("host and data options require --follow".into());
    }
    if force_after_ready && mode != shell::Mode::Fixture { return Err("force test requires --fixture".into()); }
    if deadline.is_some_and(|ms| ms > 180000) {
        let scoped_ids = ["CCV_GATE_THREAD_A", "CCV_GATE_THREAD_B"].map(|name| {
            std::env::var(name).ok().and_then(|id| collectors::parse_reference(&id))
        });
        if mode != shell::Mode::Follow || handles.len() != 2 || data_root.is_none() || identity_worker.is_none()
            || !matches!(scoped_ids, [Some(ref a), Some(ref b)] if a != b)
        {
            return Err("long inspection requires two explicit synthetic windows and references".into());
        }
    }
    Ok(Arguments { mode, run: run.ok_or("specify --run-root")?, handles, deadline, data_root, identity_worker, worker, force_after_ready })
}

fn confined(path: &Path, root: &Path) -> bool {
    path.is_absolute() && path.starts_with(root) && path != root
        && !path.components().any(|item| matches!(item, Component::ParentDir))
}

fn validate(args: &Arguments) -> io::Result<()> {
    if !confined(&args.run, runtime_root()) { return Err(io::Error::other("run-root-outside-viewer")); }
    no_reparse(&args.run)?;
    if let Some(path) = &args.identity_worker {
        let allowed_helper = match PORTABLE_DATA.get() {
            Some(_) => std::env::current_exe()?.parent().is_some_and(|dir| path.as_path() == dir.join("ContextViewer.Identity.exe")),
            None => confined(path, runtime_root()) || source_root().is_some_and(|root| confined(path, root)),
        };
        if !allowed_helper || !path.is_file() {
            return Err(io::Error::other("identity-helper-outside-viewer"));
        }
        no_reparse(path)?;
    }
    Ok(())
}

struct Job(HANDLE);

impl Job {
    fn create(daily: bool) -> io::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(null(), null());
            if handle.is_null() { return Err(io::Error::last_os_error()); }
            let job = Self(handle);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if daily { info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_BREAKAWAY_OK; }
            if SetInformationJobObject(handle, JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    fn active(&self) -> Option<u32> {
        unsafe {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = zeroed();
            let result = QueryInformationJobObject(self.0, JobObjectBasicAccountingInformation,
                (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32, null_mut());
            (result != 0).then_some(info.ActiveProcesses)
        }
    }
}

impl Drop for Job { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }

fn empty_or_new(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    no_reparse(path)?;
    if fs::read_dir(path)?.next().is_some() { return Err(io::Error::other("run-root-must-be-empty")); }
    Ok(())
}

fn sweep(path: &Path) -> bool {
    if !path.exists() { return true; }
    if !confined(path, runtime_root()) || no_reparse(path).is_err() { return false; }
    let Ok(entries) = fs::read_dir(path) else { return false; };
    for entry in entries {
        let Ok(entry) = entry else { return false; };
        let Ok(info) = fs::symlink_metadata(entry.path()) else { return false; };
        if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 { return false; }
        if info.is_dir() && !sweep(&entry.path()) { return false; }
    }
    fs::remove_dir_all(path).is_ok() || !path.exists()
}

fn supervisor(args: Arguments, original: &[String]) -> Result<(), Box<dyn Error>> {
    empty_or_new(&args.run)?;
    let webview = args.run.join("webview");
    let temp = args.run.join("tmp");
    let start = args.run.join("start.tmp");
    let ready = args.run.join("webview-ready.tmp");
    fs::create_dir(&temp)?;
    let job = Job::create(args.mode == shell::Mode::Daily)?;
    let mut launch = Command::new(std::env::current_exe()?);
    if args.mode == shell::Mode::Daily {
        launch.env_remove("CCV_GATE_THREAD_A").env_remove("CCV_GATE_THREAD_B");
    }
    let mut child = launch.args(original).arg("--worker")
        .creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null())
        .env("TEMP", &temp).env("TMP", &temp).env("WEBVIEW2_USER_DATA_FOLDER", &webview).spawn()?;
    if unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle().cast()) } == 0 {
        let problem = io::Error::last_os_error();
        let _ = child.kill();
        let _ = child.wait();
        let _ = sweep(&temp);
        return Err(problem.into());
    }
    fs::write(&start, b"go")?;
    let mut forced = false;
    let mut forced_members = None;
    if args.force_after_ready {
        let until = Instant::now() + Duration::from_secs(30);
        while Instant::now() < until && child.try_wait()?.is_none() {
            if ready.is_file() {
                forced_members = job.active();
                child.kill()?;
                forced = true;
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        if !forced && child.try_wait()?.is_none() { child.kill()?; }
    }
    let exit = child.wait()?;
    let until = Instant::now() + Duration::from_secs(if forced { 0 } else { 3 });
    while Instant::now() < until && job.active().is_some_and(|active| active > 0) {
        thread::sleep(Duration::from_millis(75));
    }
    let before_reap = job.active();
    if before_reap.is_some_and(|active| active > 0) {
        unsafe { TerminateJobObject(job.0, 1); }
        let until = Instant::now() + Duration::from_secs(4);
        while Instant::now() < until && job.active().is_some_and(|active| active > 0) {
            thread::sleep(Duration::from_millis(75));
        }
    }
    let pending = job.active();
    drop(job);
    let user_data_observed = fs::read_dir(&webview).is_ok_and(|mut entries| entries.next().is_some());
    let mut cleaned = false;
    for _ in 0..40 {
        if sweep(&webview) && sweep(&temp) { cleaned = true; break; }
        thread::sleep(Duration::from_millis(125));
    }
    let saw_ready = ready.is_file();
    let _ = fs::remove_file(&ready);
    let _ = fs::remove_file(start);
    let _ = fs::remove_file(args.run.join("gate-stop.tmp"));
    let report = args.run.join("result.json");
    let mut record: Value = fs::read(&report).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| json!({"mode": args.mode.name(), "workerReport": false}));
    record["supervisor"] = json!({
        "exitCode": exit.code(), "forced": forced, "webviewReadyMarker": saw_ready,
        "ownedProcessCountAtForce": forced_members, "jobProcessesBeforeFallback": before_reap,
        "remainingJobProcesses": pending,
        "dedicatedWebViewUserDataObserved": user_data_observed,
        "webviewAndTemporaryDirectoriesRemoved": cleaned, "jobKillOnClose": true
    });
    fs::write(&report, serde_json::to_vec_pretty(&record)?)?;
    println!("{}", report.display());
    if cleaned && pending == Some(0) && (forced || exit.success()) { Ok(()) }
    else { Err("shell gate worker failed or did not clean up".into()) }
}

fn work(args: Arguments) -> Result<(), Box<dyn Error>> {
    let start = args.run.join("start.tmp");
    let until = Instant::now() + Duration::from_secs(8);
    while !start.is_file() && Instant::now() < until { thread::sleep(Duration::from_millis(50)); }
    if !start.is_file() { return Err("owned process job handshake missing".into()); }
    let per_monitor = host::set_per_monitor_v2();
    if !per_monitor { return Err("Per-Monitor V2 is unavailable".into()); }
    let integration_focus = (args.mode == shell::Mode::Fixture && std::env::var("CCV_M3_INTEGRATION").as_deref() == Ok("1"))
        .then(fixture::capture_focus).flatten();
    let fixtures;
    let scope = if args.mode == shell::Mode::Fixture {
        let (owned, windows) = fixture::Fixtures::start()?;
        fixtures = Some(owned);
        host::Scope::Owned(windows)
    } else {
        fixtures = None;
        if args.mode == shell::Mode::Daily { host::Scope::Daily } else { host::Scope::Store(args.handles) }
    };
    let restore_targets = if integration_focus.is_some() {
        match &scope { host::Scope::Owned(windows) => windows.clone(), _ => Vec::new() }
    } else { Vec::new() };
    let result = shell::run(shell::Options {
        mode: args.mode, root: args.run, scope, deadline_ms: args.deadline, data_root: args.data_root,
        identity_worker: args.identity_worker, force_test: args.force_after_ready,
    }, per_monitor);
    fixture::restore_focus(integration_focus, &restore_targets);
    drop(fixtures);
    result
}

fn run() -> Result<(), Box<dyn Error>> {
    let original: Vec<String> = std::env::args().skip(1).collect();
    let args = if original.first().is_some_and(|arg| arg == "--portable-root") {
        let root = original.get(1).ok_or("portable-root-required")?;
        let owned = portable_data(Path::new(root), &std::env::current_exe()?)?;
        PORTABLE_DATA.set(owned).map_err(|_| "portable-root-already-initialized")?;
        let rest = &original[2..];
        if rest.first().is_none_or(|arg| !matches!(arg.as_str(), "--standalone" | "--daily" | "--m3-cli" | "--list")) {
            return Err("portable-mode-unavailable".into());
        }
        rest
    } else {
        let root = dev_paths::development_runtime_root()?;
        no_reparse(&root)?;
        DEVELOPMENT_ROOT.set(root).map_err(|_| "development-root-already-initialized")?;
        original.as_slice()
    };
    if args.first().is_some_and(|command| command == "--m3-cli") {
        return m3_cli::run(&args[1..]);
    }
    if args == ["--list"] {
        let desktop = host::set_per_monitor_v2();
        let foreground = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } as isize;
        let views: Vec<_> = host::store_metadata().into_iter().map(|view| json!({
            "alias": view.target.alias, "hwnd": format!("0x{:X}", view.target.hwnd), "dpi": view.dpi,
            "frame": view.frame.map(|frame| [frame.left, frame.top, frame.right, frame.bottom]),
            "state": view.state, "foreground": view.target.hwnd == foreground
        })).collect();
        println!("{}", serde_json::to_string_pretty(&json!({"perMonitorV2": desktop, "windows": views}))?);
        return Ok(());
    }
    if args.len() == 2 && args[0] == "--fixture-host" { return Ok(fixture::host_process(&args[1])?); }
    let parsed = parse(args)?;
    validate(&parsed)?;
    if parsed.worker { work(parsed) } else { supervisor(parsed, &original) }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("HostGate: {error}");
        std::process::exit(1);
    }
}
