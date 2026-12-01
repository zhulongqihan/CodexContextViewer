use crate::host::{self, hwnd};
use std::io::{self, BufRead, BufReader, Write};
use std::mem::zeroed;
use std::os::windows::process::CommandExt;
use std::ptr::null_mut;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::thread;
use std::time::Duration;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, mouse_event, ReleaseCapture, SetCapture, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_WHEEL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub struct Fixtures(Vec<Child>);
const WM_FIXTURE_COUNT: u32 = WM_APP + 45;
static BUTTON_DOWN: AtomicBool = AtomicBool::new(false);
static CLICKS: AtomicUsize = AtomicUsize::new(0);
static WHEELS: AtomicUsize = AtomicUsize::new(0);
static DRAGS: AtomicUsize = AtomicUsize::new(0);

impl Fixtures {
    pub fn start() -> io::Result<(Self, Vec<(isize, u32)>)> {
        let mut running = Self(Vec::new());
        let executable = std::env::current_exe()?;
        let mut windows = Vec::new();
        for alias in ["A", "B"] {
            let mut child = Command::new(&executable).args(["--fixture-host", alias])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::piped()).spawn()?;
            let pid = child.id();
            let mut line = String::new();
            let out = child.stdout.take().ok_or_else(|| io::Error::other("fixture-pipe"))?;
            running.0.push(child);
            BufReader::new(out).read_line(&mut line)?;
            let hwnd = line.trim().parse().map_err(|_| io::Error::other("fixture-handshake"))?;
            windows.push((hwnd, pid));
        }
        Ok((running, windows))
    }
}

impl Drop for Fixtures {
    fn drop(&mut self) {
        for child in &mut self.0 {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

unsafe extern "system" fn fixture_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_DESTROY => { PostQuitMessage(0); return 0; }
        WM_LBUTTONDOWN => {
            BUTTON_DOWN.store(true, Relaxed);
            CLICKS.fetch_add(1, Relaxed);
            SetCapture(window);
        }
        WM_LBUTTONUP => { BUTTON_DOWN.store(false, Relaxed); ReleaseCapture(); }
        WM_MOUSEMOVE if BUTTON_DOWN.load(Relaxed) => { DRAGS.fetch_add(1, Relaxed); }
        WM_MOUSEWHEEL => { WHEELS.fetch_add(1, Relaxed); }
        WM_FIXTURE_COUNT => {
            return match wparam {
                0 => CLICKS.load(Relaxed) as isize,
                1 => WHEELS.load(Relaxed) as isize,
                2 => DRAGS.load(Relaxed) as isize,
                _ => 0,
            };
        }
        _ => {}
    }
    DefWindowProcW(window, message, wparam, lparam)
}

fn wide(word: &str) -> Vec<u16> { word.encode_utf16().chain(Some(0)).collect() }

pub fn host_process(alias: &str) -> io::Result<()> {
    if !["A", "B"].contains(&alias) { return Err(io::Error::other("invalid-fixture-alias")); }
    if !host::set_per_monitor_v2() { return Err(io::Error::other("fixture-dpi")); }
    let screens = host::monitors();
    let desk = screens.iter().find(|area| area.left == 0 && area.top >= 0)
        .or_else(|| screens.first()).ok_or_else(|| io::Error::other("fixture-monitor"))?;
    let name = wide("CcvGateOwnedHost");
    let heading = wide(&format!("Viewer M1 owned host fixture {alias}"));
    unsafe {
        let module = GetModuleHandleW(null_mut());
        let mut class: WNDCLASSW = zeroed();
        class.lpfnWndProc = Some(fixture_proc);
        class.hInstance = module;
        class.lpszClassName = name.as_ptr();
        class.hCursor = LoadCursorW(null_mut(), IDC_ARROW);
        class.hbrBackground = 6usize as _;
        if RegisterClassW(&class) == 0 { return Err(io::Error::last_os_error()); }
        let x = if alias == "A" { desk.left + 25 } else { desk.left + desk.width() / 2 + 20 };
        let window = CreateWindowExW(0, name.as_ptr(), heading.as_ptr(), WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            x, desk.top + 35, (desk.width() / 2 - 60).max(350), desk.height().min(650) - 60,
            null_mut(), null_mut(), module, null_mut());
        if window.is_null() { return Err(io::Error::last_os_error()); }
        println!("{}", window as isize);
        io::stdout().flush()?;
        let mut message: MSG = zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    Ok(())
}

pub fn activate_owned(number: isize, expected_pid: u32) -> bool {
    let window = hwnd(number);
    unsafe {
        let mut pid = 0;
        if GetWindowThreadProcessId(window, &mut pid) == 0 || pid != expected_pid { return false; }
        if GetForegroundWindow() == window { return true; }
        if SetForegroundWindow(window) != 0 && GetForegroundWindow() == window { return true; }
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        if SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, flags) == 0 { return false; }
        let result = click_caption(window);
        SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
        result
    }
}

pub fn is_target(number: isize, expected_pid: u32) -> bool {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd(number), &mut pid) != 0 && pid == expected_pid }
}

pub fn hit(point: POINT) -> isize {
    unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) as isize }
}

pub fn foreground() -> isize { unsafe { GetForegroundWindow() as isize } }

pub struct FocusIdentity { window: isize, pid: u32, created: u64 }

fn focus_signature(window: isize) -> Option<FocusIdentity> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let mut pid = 0u32;
    unsafe {
        if GetWindowThreadProcessId(hwnd(window), &mut pid) == 0 { return None; }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() { return None; }
        let mut creation: FILETIME = zeroed();
        let mut end: FILETIME = zeroed();
        let mut kernel: FILETIME = zeroed();
        let mut user: FILETIME = zeroed();
        let found = GetProcessTimes(process, &mut creation, &mut end, &mut kernel, &mut user) != 0;
        CloseHandle(process);
        let created = (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime);
        (found && created != 0).then_some(FocusIdentity { window, pid, created })
    }
}

pub fn capture_focus() -> Option<FocusIdentity> { focus_signature(foreground()) }

pub fn restore_focus(saved: Option<FocusIdentity>, owned: &[(isize,u32)]) {
    let Some(saved) = saved else { return; };
    let front = foreground();
    if front == saved.window || !owned.iter().any(|&(window,pid)| front == window && is_target(window,pid)) { return; }
    if focus_signature(saved.window).is_some_and(|now| now.pid == saved.pid && now.created == saved.created)
        && host::visible_frame(saved.window).is_some()
    {
        unsafe { SetForegroundWindow(hwnd(saved.window)) };
    }
}

pub enum Gesture { Click, Wheel, Drag(POINT) }

pub fn mouse(number: isize, expected_pid: u32, point: POINT, gesture: Gesture) -> bool {
    if !is_target(number, expected_pid) || hit(point) != number { return false; }
    if let Gesture::Drag(target) = gesture {
        let target_number = hit(target);
        if target_number != number && !is_target(target_number, expected_pid) { return false; }
    }
    unsafe {
        let mut origin: POINT = zeroed();
        if GetCursorPos(&mut origin) == 0 || SetCursorPos(point.x, point.y) == 0 { return false; }
        if hit(point) != number { SetCursorPos(origin.x, origin.y); return false; }
        match gesture {
            Gesture::Click => {
                mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
            }
            Gesture::Wheel => mouse_event(MOUSEEVENTF_WHEEL, 0, 0, 120, 0),
            Gesture::Drag(target) => {
                mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                for step in 1..=5 {
                    thread::sleep(Duration::from_millis(35));
                    SetCursorPos(point.x + (target.x - point.x) * step / 5,
                        point.y + (target.y - point.y) * step / 5);
                }
                mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
            }
        }
        thread::sleep(Duration::from_millis(150));
        SetCursorPos(origin.x, origin.y);
    }
    true
}

pub fn key(number: isize, expected_pid: u32, virtual_key: u8) -> bool {
    if !is_target(number, expected_pid) || foreground() != number { return false; }
    unsafe {
        keybd_event(virtual_key, 0, 0, 0);
        keybd_event(virtual_key, 0, KEYEVENTF_KEYUP, 0);
    }
    thread::sleep(Duration::from_millis(130));
    true
}

pub fn counters(number: isize, expected_pid: u32) -> Option<[usize; 3]> {
    if !is_target(number, expected_pid) { return None; }
    let mut result = [0; 3];
    for (index, count) in result.iter_mut().enumerate() {
        if unsafe { SendMessageTimeoutW(hwnd(number), WM_FIXTURE_COUNT, index, 0,
            SMTO_ABORTIFHUNG, 200, count) } == 0 { return None; }
    }
    Some(result)
}

pub fn set_bounds(number: isize, pid: u32, bounds: crate::host::Frame, top_order: Option<bool>) -> bool {
    if !is_target(number, pid) { return false; }
    let (order, flags) = match top_order {
        Some(true) => (HWND_TOPMOST, SWP_NOACTIVATE),
        Some(false) => (HWND_NOTOPMOST, SWP_NOACTIVATE),
        None => (null_mut(), SWP_NOACTIVATE | SWP_NOZORDER),
    };
    unsafe { SetWindowPos(hwnd(number), order, bounds.left, bounds.top, bounds.width(), bounds.height(), flags) != 0 }
}

pub fn bounds(number: isize) -> Option<crate::host::Frame> {
    let mut rect: RECT = unsafe { zeroed() };
    (unsafe { GetWindowRect(hwnd(number), &mut rect) } != 0).then(|| rect.into())
}

unsafe fn click_caption(window: HWND) -> bool {
    let mut box_: RECT = zeroed();
    if GetWindowRect(window, &mut box_) == 0 { return false; }
    for y in (box_.top + 15..box_.top + 48).step_by(4) {
        for x in (box_.left + 100..box_.right - 220).step_by(16) {
            let point = POINT { x, y };
            if GetAncestor(WindowFromPoint(point), GA_ROOT) != window { continue; }
            let mut result = 0;
            let coords = ((x as u16 as u32) | ((y as u16 as u32) << 16)) as isize;
            if SendMessageTimeoutW(window, WM_NCHITTEST, 0, coords, SMTO_ABORTIFHUNG, 60, &mut result) == 0
                || result != HTCAPTION as usize
            {
                continue;
            }
            let mut origin: POINT = zeroed();
            if GetCursorPos(&mut origin) == 0 || SetCursorPos(x, y) == 0 { return false; }
            if GetAncestor(WindowFromPoint(point), GA_ROOT) == window {
                mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                thread::sleep(Duration::from_millis(180));
            }
            SetCursorPos(origin.x, origin.y);
            return GetForegroundWindow() == window;
        }
    }
    false
}
