use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};
use std::sync::{mpsc, Arc, atomic::{AtomicBool, Ordering}};
use std::thread;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::Storage::Packaging::Appx::{GetPackageFamilyName, GetPackageFullName};
use windows_sys::Win32::System::Threading::{
    GetCurrentThreadId, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::HiDpi::{
    AreDpiAwarenessContextsEqual, GetDpiForWindow, GetThreadDpiAwarenessContext,
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const BASELINE_PACKAGE: &str = "OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0";
const STORE_FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";
const MIN_FRAME_WIDTH: i32 = 160;

#[derive(Clone, Debug)]
pub struct HostTarget {
    pub alias: String,
    pub hwnd: isize,
    pub pid: u32,
    pub process_start_file_time: u64,
    pub window_generation: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Frame {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl From<RECT> for Frame {
    fn from(rect: RECT) -> Self {
        Self { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    }
}

impl Frame {
    pub fn width(self) -> i32 { self.right - self.left }
    pub fn height(self) -> i32 { self.bottom - self.top }

    pub fn intersect(self, other: Self) -> Option<Self> {
        let result = Frame {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        (result.width() > 0 && result.height() > 0).then_some(result)
    }
}

#[derive(Clone, Debug)]
pub struct HostView {
    pub target: HostTarget,
    pub frame: Option<Frame>,
    pub work: Option<Frame>,
    pub dpi: u32,
    pub state: &'static str,
}

#[derive(Clone)]
pub enum Scope {
    Store(Vec<isize>),
    Daily,
    Owned(Vec<(isize, u32)>),
}

#[derive(Clone, Default)]
pub struct Update {
    pub windows: Vec<HostView>,
    pub foreground: isize,
    pub events_seen: u64,
    pub hooks: usize,
    pub content_windows: HashSet<isize>,
    pub pointer_press: Option<isize>,
}

pub struct Tracking {
    pub foreground: isize,
    pub geometry: Option<HostView>,
    pub pointer: Option<(POINT, bool, Instant)>,
    pub events_seen: u64,
    pub content_windows: HashSet<isize>,
}

pub enum WatchUpdate {
    Full(Update),
    Track(Tracking),
}

struct ProcessHandle(windows_sys::Win32::Foundation::HANDLE);

impl Drop for ProcessHandle {
    fn drop(&mut self) { unsafe { CloseHandle(self.0) }; }
}

pub fn hwnd(number: isize) -> HWND { number as HWND }

pub fn set_per_monitor_v2() -> bool {
    unsafe {
        let mode = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2;
        SetProcessDpiAwarenessContext(mode);
        AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(), mode) != 0
    }
}

fn process_signature(number: isize, fixture_pid: Option<u32>, daily: bool) -> Option<(u32, u64)> {
    let window = hwnd(number);
    let mut pid = 0;
    unsafe {
        if GetWindowThreadProcessId(window, &mut pid) == 0 || GetAncestor(window, GA_ROOT) != window
            || !GetWindow(window, GW_OWNER).is_null()
        {
            return None;
        }
        let process = ProcessHandle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
        if process.0.is_null() { return None; }

        if let Some(allowed) = fixture_pid {
            if allowed != pid { return None; }
        } else {
            let mut name = [0u16; 256];
            let mut count = name.len() as u32;
            let status = if daily { GetPackageFamilyName(process.0, &mut count, name.as_mut_ptr()) }
                else { GetPackageFullName(process.0, &mut count, name.as_mut_ptr()) };
            if status != 0 || String::from_utf16_lossy(&name[..count.saturating_sub(1) as usize]) !=
                if daily { STORE_FAMILY } else { BASELINE_PACKAGE }
            {
                return None;
            }
            let mut path = [0u16; 4096];
            let mut size = path.len() as u32;
            if QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut size) == 0
                || !String::from_utf16_lossy(&path[..size as usize])
                    .rsplit('\\').next().is_some_and(|name| name.eq_ignore_ascii_case("ChatGPT.exe"))
            {
                return None;
            }
        }
        let mut born: FILETIME = zeroed();
        let mut ended: FILETIME = zeroed();
        let mut kernel: FILETIME = zeroed();
        let mut user: FILETIME = zeroed();
        if GetProcessTimes(process.0, &mut born, &mut ended, &mut kernel, &mut user) == 0 { return None; }
        let created = (u64::from(born.dwHighDateTime) << 32) | u64::from(born.dwLowDateTime);
        (created != 0).then_some((pid, created))
    }
}

pub fn matches_daily_host(target: &HostTarget) -> bool {
    process_signature(target.hwnd, None, true) == Some((target.pid, target.process_start_file_time))
}

pub fn package_version(target: &HostTarget) -> Option<String> {
    if !matches_daily_host(target) { return None; }
    let process = unsafe { ProcessHandle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, target.pid)) };
    if process.0.is_null() { return None; }
    let mut name = [0u16; 256];
    let mut count = name.len() as u32;
    if unsafe { GetPackageFullName(process.0, &mut count, name.as_mut_ptr()) } != 0 { return None; }
    let package = String::from_utf16(name.get(..count.checked_sub(1)? as usize)?).ok()?;
    let version = package.strip_prefix("OpenAI.Codex_")?.split_once('_')?.0;
    (version.split('.').count() == 4 && version.split('.').all(|part| part.parse::<u16>().is_ok())).then(|| version.to_owned())
}

pub fn visible_frame(number: isize) -> Option<Frame> {
    let window = hwnd(number);
    unsafe {
        if IsWindowVisible(window) == 0 || IsIconic(window) != 0 { return None; }
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&mut cloaked as *mut u32).cast(), 4) < 0
            || cloaked != 0
        {
            return None;
        }
        let mut rect: RECT = zeroed();
        if DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut rect as *mut RECT).cast(), size_of::<RECT>() as u32) < 0
        {
            return None;
        }
        let frame: Frame = rect.into();
        (frame.width() > 0 && frame.height() > 0).then_some(frame)
    }
}

fn working_area(number: isize) -> Option<Frame> {
    unsafe {
        let monitor = MonitorFromWindow(hwnd(number), MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        (!monitor.is_null() && GetMonitorInfoW(monitor, &mut info) != 0).then(|| info.rcWork.into())
    }
}

pub fn monitors() -> Vec<Frame> {
    unsafe extern "system" fn append(monitor: windows_sys::Win32::Graphics::Gdi::HMONITOR,
        _dc: windows_sys::Win32::Graphics::Gdi::HDC, _rect: *mut RECT, data: isize) -> i32 {
        let mut info: MONITORINFO = zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) != 0 {
            (&mut *(data as *mut Vec<Frame>)).push(info.rcWork.into());
        }
        1
    }
    let mut list = Vec::new();
    unsafe {
        windows_sys::Win32::Graphics::Gdi::EnumDisplayMonitors(
            null_mut(), null(), Some(append), (&mut list as *mut Vec<Frame>) as isize,
        );
    }
    list
}

fn enumerate_store(daily: bool) -> Vec<(isize, Option<u32>)> {
    unsafe extern "system" fn append(window: HWND, data: isize) -> i32 {
        if IsWindowVisible(window) != 0 {
            (&mut *(data as *mut Vec<isize>)).push(window as isize);
        }
        1
    }
    let mut all = Vec::new();
    unsafe { EnumWindows(Some(append), (&mut all as *mut Vec<isize>) as isize) };
    all.into_iter()
        .filter(|&number| discoverable(number, daily))
        .filter(|&number| process_signature(number, None, daily).is_some())
        .map(|number| (number, None))
        .collect()
}

fn discoverable(number: isize, daily: bool) -> bool {
    (daily && unsafe { IsIconic(hwnd(number)) } != 0)
        || visible_frame(number).is_some_and(|frame| frame.width() >= MIN_FRAME_WIDTH)
}

fn window_state(number: isize, frame: Option<Frame>) -> &'static str {
    if unsafe { IsIconic(hwnd(number)) } != 0 { "minimized" }
    else if frame.is_none() { "hidden-or-cloaked" } else { "visible" }
}

pub fn store_metadata() -> Vec<HostView> {
    let mut windows: Vec<_> = enumerate_store(true).into_iter().filter_map(|(number, _)| {
        let (pid, created) = process_signature(number, None, true)?;
        let frame = visible_frame(number);
        Some(HostView {
            target: HostTarget { alias: String::new(), hwnd: number, pid,
                process_start_file_time: created, window_generation: 0 },
            frame, work: working_area(number), dpi: unsafe { GetDpiForWindow(hwnd(number)) },
            state: window_state(number, frame),
        })
    }).collect();
    windows.sort_by_key(|window| window.frame.map_or(i32::MAX, |frame| frame.left));
    for (index, window) in windows.iter_mut().enumerate() {
        window.target.alias = format!("W{}", index + 1);
    }
    windows
}

#[derive(Default)]
struct Registry {
    registered: HashMap<isize, HostTarget>,
    next_generation: u64,
}

impl Registry {
    fn track(&self, number: isize) -> Option<HostView> {
        let target = self.registered.get(&number)?;
        let mut pid = 0;
        let window = hwnd(number);
        if unsafe { GetWindowThreadProcessId(window, &mut pid) } == 0 || pid != target.pid { return None; }
        Some(HostView {
            target: target.clone(), frame: Some(visible_frame(number)?), work: working_area(number),
            dpi: unsafe { GetDpiForWindow(window) }, state: "visible",
        })
    }

    fn read(&mut self, scope: &Scope, destroyed: &[isize]) -> Vec<HostView> {
        for gone in destroyed { self.registered.remove(gone); }
        let daily = matches!(scope, Scope::Daily);
        let mut wanted = match scope {
            Scope::Daily => {
                let mut windows = enumerate_store(true);
                let front = unsafe { GetForegroundWindow() } as isize;
                windows.sort_by_key(|&(number, _)| (number != front, !self.registered.contains_key(&number)));
                windows.truncate(2);
                windows
            }
            Scope::Store(explicit) if explicit.is_empty() => {
                let mut seen = enumerate_store(false);
                for &number in self.registered.keys() {
                    if !seen.iter().any(|&(known, _)| known == number) { seen.push((number, None)); }
                }
                seen
            }
            Scope::Store(explicit) => explicit.iter().map(|&number| (number, None)).collect(),
            Scope::Owned(owned) => owned.iter().map(|&(number, pid)| (number, Some(pid))).collect(),
        };
        if matches!(scope, Scope::Store(explicit) if explicit.is_empty()) {
            wanted.sort_by_key(|&(number, _)| visible_frame(number).map_or(i32::MAX, |frame| frame.left));
        }

        let frames: Vec<_> = wanted.into_iter()
            .filter_map(|(number, fixture)| process_signature(number, fixture, daily).map(|sig| (number, sig)))
            .collect();
        self.registered.retain(|number, target| frames.iter().any(|&(hwnd, (pid, born))| {
            *number == hwnd && target.pid == pid && target.process_start_file_time == born
        }));

        let mut views = Vec::new();
        for (number, (pid, born)) in frames {
            let record = match self.registered.get(&number) {
                Some(record) => record.clone(),
                None => {
                    if !discoverable(number, daily) { continue; }
                    let explicit_alias = match scope {
                        Scope::Store(explicit) => explicit.iter().position(|&expected| expected == number),
                        Scope::Daily => None,
                        Scope::Owned(entries) => entries.iter().position(|&(expected, _)| expected == number),
                    }.and_then(|index| ["A", "B"].get(index).copied());
                    let Some(alias) = explicit_alias.or_else(|| ["A", "B"].into_iter()
                        .find(|alias| !self.registered.values().any(|target| &target.alias == alias))) else { continue; };
                    self.next_generation += 1;
                    let record = HostTarget { alias: alias.into(), hwnd: number, pid,
                        process_start_file_time: born, window_generation: self.next_generation };
                    self.registered.insert(number, record.clone());
                    record
                }
            };
            let frame = visible_frame(number);
            let work = working_area(number);
            let dpi = unsafe { GetDpiForWindow(hwnd(number)) };
            let state = window_state(number, frame);
            views.push(HostView { target: record, frame, work, dpi, state });
        }
        views.sort_by(|left, right| left.target.alias.cmp(&right.target.alias));
        views
    }
}

pub fn cli_for(target: &HostTarget) -> Option<std::path::PathBuf> {
    if process_signature(target.hwnd, None, true) != Some((target.pid, target.process_start_file_time)) { return None; }
    let handle = ProcessHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, target.pid) });
    if handle.0.is_null() { return None; }
    let mut path = [0u16; 4096];
    let mut size = path.len() as u32;
    if unsafe { QueryFullProcessImageNameW(handle.0, 0, path.as_mut_ptr(), &mut size) } == 0 { return None; }
    let executable = std::path::PathBuf::from(String::from_utf16_lossy(&path[..size as usize]));
    let bundled_cli = executable.parent()?.join("resources").join("codex.exe");
    (bundled_cli.is_file() && crate::no_reparse(&bundled_cli).is_ok()).then_some(bundled_cli)
}

pub fn dark_theme(target: &HostTarget) -> Option<&'static str> {
    let mut dark = 0u32;
    let result = unsafe { DwmGetWindowAttribute(hwnd(target.hwnd), 20, (&mut dark as *mut u32).cast(), 4) };
    (result == 0).then_some(if dark == 0 { "light" } else { "dark" })
}

#[derive(Default)]
struct Events {
    system: bool,
    count: u64,
    destroyed: Vec<isize>,
    content: HashSet<isize>,
    geometry: HashSet<isize>,
    visibility: HashSet<isize>,
    finished: HashSet<isize>,
}

thread_local! { static EVENTS: RefCell<Events> = RefCell::new(Events::default()); }

fn identity_change_event(kind: u32, object: i32) -> bool {
    // Moving the viewport or the caret alone is not a navigation signal.
    // The visible window keeps its normal two-sample identity probes.
    object != OBJID_CARET && matches!(kind, EVENT_OBJECT_FOCUS | EVENT_OBJECT_NAMECHANGE | EVENT_OBJECT_SELECTION)
}

#[cfg(test)]
#[test]
fn scrolling_and_caret_events_do_not_clear_the_chat_on_each_frame() {
    let cleared = (0..60).filter(|_| identity_change_event(EVENT_OBJECT_CONTENTSCROLLED, OBJID_CLIENT)).count();
    assert_eq!(cleared, 0, "scroll-only frames that clear the chat");
    assert!(!identity_change_event(EVENT_OBJECT_NAMECHANGE, OBJID_CARET));
    assert!(identity_change_event(EVENT_OBJECT_FOCUS, OBJID_CLIENT));
    assert!(identity_change_event(EVENT_OBJECT_NAMECHANGE, OBJID_WINDOW));
    assert!(identity_change_event(EVENT_OBJECT_SELECTION, OBJID_CLIENT), "sidebar navigation can reuse keyboard focus");
    assert!(!identity_change_event(EVENT_OBJECT_TEXTSELECTIONCHANGED, OBJID_CLIENT));
}

unsafe extern "system" fn win_event(_: HWINEVENTHOOK, kind: u32, window: HWND, object: i32,
    child: i32, _: u32, _: u32) {
    let content = identity_change_event(kind, object);
    if content || matches!(kind, EVENT_SYSTEM_FOREGROUND | EVENT_SYSTEM_DESKTOPSWITCH | EVENT_SYSTEM_MOVESIZESTART
        | EVENT_SYSTEM_MOVESIZEEND | EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND)
        || (!window.is_null() && object == OBJID_WINDOW && child == CHILDID_SELF as i32)
    {
        EVENTS.with(|events| {
            let mut events = events.borrow_mut();
            events.count += 1;
            let id = window as isize;
            match kind {
                EVENT_SYSTEM_FOREGROUND | EVENT_SYSTEM_DESKTOPSWITCH => events.system = true,
                EVENT_SYSTEM_MOVESIZESTART | EVENT_OBJECT_LOCATIONCHANGE if events.geometry.len() < 256 => { events.geometry.insert(id); }
                EVENT_SYSTEM_MOVESIZEEND if events.finished.len() < 256 => { events.finished.insert(id); }
                EVENT_OBJECT_DESTROY if events.destroyed.len() < 256 => { events.destroyed.push(id); }
                EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND | EVENT_OBJECT_SHOW | EVENT_OBJECT_HIDE
                    if events.visibility.len() < 256 => { events.visibility.insert(id); }
                _ if content && !window.is_null() && events.content.len() < 256 => {
                    events.content.insert(GetAncestor(window, GA_ROOT) as isize);
                }
                _ => {}
            }
        });
    }
}

pub struct Watcher {
    thread_id: u32,
    thread: Option<thread::JoinHandle<bool>>,
}

impl Watcher {
    pub fn start(scope: Scope, orb_tracking: Arc<AtomicBool>, publish: impl Fn(WatchUpdate) + Send + 'static) -> Result<Self, &'static str> {
        let (tx, rx) = mpsc::sync_channel(1);
        let thread = thread::spawn(move || unsafe {
            let mut message: MSG = zeroed();
            PeekMessageW(&mut message, null_mut(), 0, 0, PM_NOREMOVE);
            let daily = matches!(scope, Scope::Daily);
            let timer = SetTimer(null_mut(), 0, if daily {16} else {60}, None);
            let mut ranges = vec![
                (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
                (EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_DESKTOPSWITCH),
                (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
                (EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
                (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
                (EVENT_OBJECT_FOCUS, EVENT_OBJECT_FOCUS),
                (EVENT_OBJECT_SELECTION, EVENT_OBJECT_SELECTION),
                (EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE),
            ];
            if daily { ranges.push((EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND)); }
            let hooks: Vec<_> = ranges.into_iter().map(|(first, last)| SetWinEventHook(first, last, null_mut(), Some(win_event),
                0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS)).collect();
            let ready = timer != 0 && hooks.iter().all(|hook| !hook.is_null());
            let _ = tx.send((GetCurrentThreadId(), ready));
            if ready {
                let mut registry = Registry::default();
                let mut left_down = false;
                let mut last_full = None::<Instant>;
                let mut last_foreground = 0;
                let mut motion = None::<Instant>;
                let mut last_geometry = None;
                while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                    if message.message != WM_TIMER { continue; }
                    let now = Instant::now();
                    let foreground = GetForegroundWindow() as isize;
                    let mut pointer_press = None;
                    let mut pointer = None;
                    if daily {
                        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
                        let primary = if GetSystemMetrics(SM_SWAPBUTTON) == 0 { VK_LBUTTON } else { VK_RBUTTON };
                        let down = GetAsyncKeyState(primary as i32) < 0;
                        let dragging = orb_tracking.load(Ordering::Relaxed);
                        let host_press = down && !left_down && registry.registered.contains_key(&foreground);
                        if dragging || host_press {
                            let mut point = zeroed();
                            if GetCursorPos(&mut point) != 0 {
                                if dragging { pointer = Some((point, down, now)); }
                                if host_press && !dragging && GetAncestor(WindowFromPoint(point), GA_ROOT) as isize == foreground {
                                    pointer_press = Some(foreground);
                                }
                            }
                        }
                        left_down = down;
                    }
                    let mut event = EVENTS.with(|value| {
                        let mut value = value.borrow_mut();
                        let count = value.count;
                        let events = std::mem::take(&mut *value);
                        value.count = count;
                        events
                    });
                    let check_any = event.system || !event.destroyed.is_empty() || !event.visibility.is_empty();
                    let overdue = last_full.is_none_or(|time| now.duration_since(time) >= Duration::from_millis(360));
                    let known_visibility_changed = event.visibility.iter().chain(&event.destroyed)
                        .any(|number| registry.registered.contains_key(number));
                    let foreground_changed = foreground != last_foreground;
                    let full = if daily {
                        if event.geometry.contains(&foreground) && registry.registered.contains_key(&foreground) && pointer.is_none() {
                            motion = Some(now);
                        }
                        let settled = motion.is_some_and(|time| now.duration_since(time) >= Duration::from_millis(128))
                            || event.finished.contains(&foreground);
                        let idle_recheck = motion.is_none() && pointer.is_none() && (overdue || check_any);
                        if settled || foreground_changed { motion = None; }
                        last_full.is_none() || event.system || foreground_changed || known_visibility_changed
                            || settled || idle_recheck || pointer_press.is_some()
                    } else {
                        overdue || check_any || !event.geometry.is_empty() || !event.content.is_empty()
                    };
                    if full {
                        last_full = Some(now);
                        last_foreground = foreground;
                        last_geometry = None;
                        let windows = registry.read(&scope, &event.destroyed);
                        event.content.retain(|number| registry.registered.contains_key(number));
                        publish(WatchUpdate::Full(Update { windows,
                            foreground, events_seen: event.count, hooks: hooks.len(),
                            content_windows: event.content, pointer_press }));
                    } else if daily {
                        event.content.retain(|number| registry.registered.contains_key(number));
                        let geometry = motion.and_then(|_| registry.track(foreground)).filter(|view| {
                            let next = (view.target.hwnd, view.frame, view.work, view.dpi);
                            if last_geometry == Some(next) { return false; }
                            last_geometry = Some(next);
                            true
                        });
                        if geometry.is_some() || pointer.is_some() || !event.content.is_empty() {
                            publish(WatchUpdate::Track(Tracking {
                                foreground, geometry, pointer, events_seen: event.count, content_windows: event.content,
                            }));
                        }
                    }
                }
            }
            if timer != 0 { KillTimer(null_mut(), timer); }
            let mut complete = ready;
            for hook in hooks {
                if !hook.is_null() { complete &= UnhookWinEvent(hook) != 0; }
            }
            complete
        });
        let (thread_id, ready) = rx.recv_timeout(Duration::from_secs(3)).map_err(|_| "watcher-init-timeout")?;
        if !ready {
            let _ = thread.join();
            return Err("watcher-init-failed");
        }
        Ok(Self { thread_id, thread: Some(thread) })
    }

    pub fn stop(&mut self) -> bool {
        let Some(thread) = self.thread.take() else { return true; };
        unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0); }
        thread.join().unwrap_or(false)
    }
}

impl Drop for Watcher {
    fn drop(&mut self) { self.stop(); }
}

pub fn dip(value: i32, dpi: u32) -> i32 {
    (i64::from(value) * i64::from(dpi) + 48).div_euclid(96) as i32
}

fn find_occlusion(previous: isize, owned: &[isize], wanted: Frame, mut found: impl FnMut(Frame) -> bool) -> bool {
    unsafe {
        let mut above = GetWindow(hwnd(previous), GW_HWNDPREV);
        for _ in 0..256 {
            if above.is_null() { break; }
            if !owned.contains(&(above as isize)) && GetWindowLongPtrW(above, GWL_EXSTYLE) & WS_EX_TRANSPARENT as isize == 0 {
                if let Some(cover) = visible_frame(above as isize).filter(|cover| wanted.intersect(*cover).is_some()) {
                    if found(cover) { return true; }
                }
            }
            above = GetWindow(above, GW_HWNDPREV);
        }
        false
    }
}

pub fn obscured(previous: isize, owned: &[isize], wanted: Frame) -> bool {
    find_occlusion(previous, owned, wanted, |_| true)
}

pub fn occluding_frames(previous: isize, owned: &[isize], wanted: Frame) -> Vec<Frame> {
    let mut frames = Vec::new();
    find_occlusion(previous, owned, wanted, |frame| { frames.push(frame); false });
    frames
}
