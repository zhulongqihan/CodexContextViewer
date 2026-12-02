use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};
use tauri::WebviewWindow;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2_3,
    },
    TrySuspendCompletedHandler,
};
use windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};

const HIDE_GRACE: Duration = Duration::from_secs(20);
const SUSPEND_DELAY: Duration = Duration::from_millis(200);

struct Entry {
    window: WebviewWindow,
    controller: ICoreWebView2Controller,
    core: Option<ICoreWebView2_3>,
    page_loaded: Arc<AtomicBool>,
    hidden_since: Option<Instant>,
    suspend_requested: bool,
    retiring: bool,
    generation: u64,
    visibility_epoch: u64,
}

impl Entry {
    fn expires_when_hidden(&self) -> bool {
        self.window.label().split_once('-').is_some_and(|(kind, _)| {
            matches!(kind, "panel" | "workspace" | "companion" | "control" | "notice")
        })
    }
}

#[derive(Default)]
struct Webviews {
    environment: Option<ICoreWebView2Environment>,
    entries: BTreeMap<isize, Entry>,
    creating: BTreeSet<String>,
    next_generation: u64,
}

thread_local! {
    // Used exclusively on the UI thread that owns the WebView2 COM apartment.
    static WEBVIEWS: RefCell<Webviews> = RefCell::new(Webviews::default());
}

pub fn environment() -> Option<ICoreWebView2Environment> {
    WEBVIEWS.with_borrow(|webviews| webviews.environment.clone())
}

pub struct Building(String);

pub fn begin(label: String) -> Option<Building> {
    WEBVIEWS.with_borrow_mut(|webviews| {
        if webviews.environment.is_none() && !webviews.creating.is_empty() { return None; }
        webviews.creating.insert(label.clone()).then_some(Building(label))
    })
}

impl Drop for Building {
    fn drop(&mut self) {
        WEBVIEWS.with_borrow_mut(|webviews| { webviews.creating.remove(&self.0); });
    }
}

pub fn register(window: &WebviewWindow, number: isize, managed: bool, page_loaded: Arc<AtomicBool>) -> tauri::Result<()> {
    let entry_window = window.clone();
    window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = unsafe { controller.CoreWebView2() }.and_then(|view| view.cast()).ok();
        WEBVIEWS.with_borrow_mut(|webviews| {
            webviews.environment.get_or_insert_with(|| platform.environment());
            if managed {
                webviews.next_generation += 1;
                webviews.entries.insert(number, Entry {
                    window: entry_window, controller, core, page_loaded, hidden_since: Some(Instant::now()),
                    suspend_requested: false, retiring: false, generation: webviews.next_generation, visibility_epoch: 0,
                });
            }
        });
    })
}

pub fn retiring(number: isize) -> bool {
    WEBVIEWS.with_borrow(|webviews| webviews.entries.get(&number).is_some_and(|entry| entry.retiring))
}

pub fn forget(number: isize) {
    WEBVIEWS.with_borrow_mut(|webviews| { webviews.entries.remove(&number); });
}

pub fn set_visible(number: isize, visible: bool) {
    let change = WEBVIEWS.with_borrow_mut(|webviews| {
        let entry = webviews.entries.get_mut(&number)?;
        if entry.retiring || visible == entry.hidden_since.is_none() { return None; }
        let resume = visible && entry.suspend_requested;
        entry.hidden_since = (!visible).then(Instant::now);
        entry.suspend_requested = false;
        entry.visibility_epoch += 1;
        Some((entry.window.clone(), entry.controller.clone(), entry.core.clone(), resume))
    });
    let Some((window, controller, core, resume)) = change else { return; };
    unsafe {
        if visible {
            if let Some(core) = core.filter(|_| resume) { let _ = core.Resume(); }
            let _ = controller.SetIsVisible(true);
            notify_page(&window, visible);
        } else {
            // Queue the pause notification while scripts can still run. TrySuspend
            // runs on a later watcher pass, after the controller is hidden.
            notify_page(&window, visible);
            let _ = controller.SetIsVisible(false);
        }
    }
}

pub fn notify_page(window: &WebviewWindow, visible: bool) {
    let script = if visible {
        "window.CCV_SURFACE_VISIBLE=true;window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:true}));"
    } else {
        "window.CCV_SURFACE_VISIBLE=false;window.dispatchEvent(new CustomEvent('ccv-surface-visibility',{detail:false}));"
    };
    let _ = window.eval(script);
}

pub fn shutdown() {
    WEBVIEWS.with_borrow_mut(|webviews| *webviews = Webviews::default());
}

fn suspend(number: isize) {
    let pending = WEBVIEWS.with_borrow_mut(|webviews| {
        let entry = webviews.entries.get_mut(&number)?;
        if entry.retiring || entry.suspend_requested
            || !entry.page_loaded.load(Ordering::Acquire)
            || entry.hidden_since.is_none_or(|at| at.elapsed() < SUSPEND_DELAY) { return None; }
        let core = entry.core.clone()?;
        entry.suspend_requested = true;
        Some((core, entry.generation, entry.visibility_epoch))
    });
    let Some((core, generation, visibility_epoch)) = pending else { return; };
    let finish = move |suspended: bool| {
        let retry = WEBVIEWS.with_borrow_mut(|webviews| {
            let entry = webviews.entries.get_mut(&number)?;
            if entry.retiring || entry.generation != generation { return None; }
            if entry.hidden_since.is_none() {
                return suspended.then(|| entry.core.clone()).flatten();
            }
            if entry.visibility_epoch == visibility_epoch {
                entry.suspend_requested = suspended;
            }
            None
        });
        // The user may have reopened the window while Chromium was suspending.
        if let Some(core) = retry { let _ = unsafe { core.Resume() }; }
    };
    let complete = finish.clone();
    let handler = TrySuspendCompletedHandler::create(Box::new(move |status, suspended| {
        complete(status.is_ok() && suspended);
        Ok(())
    }));
    if unsafe { core.TrySuspend(&handler) }.is_err() { finish(false); }
}

pub fn destroy(number: isize) {
    let window = WEBVIEWS.with_borrow_mut(|webviews| {
        let entry = webviews.entries.get_mut(&number)?;
        if entry.retiring { return None; }
        entry.retiring = true;
        Some(entry.window.clone())
    });
    if let Some(window) = window {
        if window.destroy().is_err() {
            WEBVIEWS.with_borrow_mut(|webviews| {
                if let Some(entry) = webviews.entries.get_mut(&number) { entry.retiring = false; }
            });
        }
    }
}

pub fn reconcile() {
    let entries = WEBVIEWS.with_borrow(|webviews| {
        webviews.entries.iter().filter(|(_, entry)| !entry.retiring).map(|(&number, entry)| {
            let expires = entry.expires_when_hidden()
                && entry.hidden_since.is_some_and(|at| at.elapsed() >= HIDE_GRACE);
            (number, expires)
        }).collect::<Vec<_>>()
    });
    for (number, expired) in entries {
        let hwnd = super::hwnd(number);
        let shown = unsafe { IsWindowVisible(hwnd) != 0 };
        let visible = shown && unsafe { IsIconic(hwnd) == 0 };
        set_visible(number, visible);
        if !shown && expired {
            destroy(number);
        } else if !visible {
            suspend(number);
        }
    }
}
