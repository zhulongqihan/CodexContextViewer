use crate::collectors::unix_millis;
use crate::daily::{caption_area, caption_gaps, preferences_path, preferred_rail, title_bar, CaptionSurvey, Preferences};
use crate::fixture;
use crate::host::{self, dip, hwnd, Frame, HostTarget, HostView, Scope, Tracking, Update, WatchUpdate, Watcher};
use crate::services::Services;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::error::Error;
use std::io;
use std::mem::{size_of, zeroed};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::Foundation::{POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    CombineRgn, CreateEllipticRgn, CreateRoundRectRgn, DeleteObject, GetWindowRgn, SetWindowRgn, RGN_OR,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

mod webviews;

const BAR_WIDTH: i32 = 160;
const BAR_HEIGHT: i32 = 36;
const ORB_EDGE: i32 = 130;
const PANEL_WIDTH: i32 = 530;
const PANEL_HEIGHT: i32 = 410;
const DAILY_PANEL_HEIGHT: i32 = 552;

#[derive(Clone, Copy, PartialEq)]
pub enum Mode { Standalone, Follow, Fixture, Daily }

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Standalone => "standalone",
            Mode::Follow => "follow",
            Mode::Fixture => "fixture",
            Mode::Daily => "daily",
        }
    }
    fn supplies_identity(self) -> bool { matches!(self, Self::Daily | Self::Follow) }
}

pub struct Options {
    pub mode: Mode,
    pub root: PathBuf,
    pub scope: Scope,
    pub deadline_ms: Option<u64>,
    pub data_root: Option<PathBuf>,
    pub identity_worker: Option<PathBuf>,
    pub force_test: bool,
}

#[derive(Clone, Copy, Default, PartialEq)]
enum Shape {
    #[default]
    Plain,
    Bar(u32),
    Orb(u32, bool, bool),
}

#[derive(Clone, Copy, Default)]
struct Surface {
    window: isize,
    frame: Frame,
    shape: Shape,
    region_applied: bool,
    orb_label: Option<Frame>,
    ready: bool,
}

struct SavedSurfaceState {
    route: Option<&'static str>,
    state: Value,
}

#[derive(Default)]
struct Slot {
    host: Option<HostTarget>,
    status: &'static str,
    binding_generation: u64,
    dpi: u32,
    usable: Option<Frame>,
    dock_work: Option<Frame>,
    raw_caption_frame: Option<Frame>,
    caption_probe: Option<CaptionProbe>,
    bar_variant: &'static str,
    bar: Surface,
    orb: Surface,
    panel: Surface,
    panel_open: bool,
    panel_focus_ready: bool,
    panel_returns_to_host: bool,
    dock: Option<DockKind>,
    dock_origin: Option<HostTarget>,
    dock_collapsed: bool,
    workspace: Surface,
    companion: Surface,
    summary_pinned: bool,
    view_state: Value,
    surface_states: BTreeMap<&'static str, SavedSurfaceState>,
    handoff_surface: Option<&'static str>,
    orb_returns_to_host: bool,
    identity_active: bool,
    route: &'static str,
    expanded: bool,
    dragged: Option<(i32, i32)>,
    dragging: Option<(POINT, Frame)>,
    native_drag: Option<NativeDrag>,
    anchor_samples: u64,
    anchor_max_dip: f64,
    last_anchor: Option<(Frame, u32, Instant)>,
    transition_samples: u64,
    transition_max_dip: f64,
    focus_returns: u64,
}

impl Slot {
    fn set_orb_expanded(&mut self, expanded: bool) {
        if self.orb.orb_label.take().is_some() { self.orb.region_applied = false; }
        self.expanded = expanded;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DockKind { Workspace, Companion }

impl DockKind {
    fn label(self) -> &'static str {
        match self { Self::Workspace => "workspace", Self::Companion => "companion" }
    }
}

struct NativeDrag {
    began: Instant,
    started: POINT,
    initial: Frame,
    moved: bool,
}

struct CaptionProbe {
    key: (i32, u32, i32, i32, i32, [i32; 2]),
    survey: CaptionSurvey,
    attempted: Instant,
    resume: bool,
    gaps: Vec<(i32,i32)>,
    started: Instant,
    verified: Instant,
    band: Option<Frame>,
}

#[derive(Default)]
struct Metrics {
    timeline: Vec<Value>,
    rendered: Vec<Value>,
    invalidations: Vec<Value>,
    render_events_dropped: u64,
    invalidations_dropped: u64,
    win_events: u64,
    hooks: usize,
    fixture: Vec<Value>,
    fast_follow_frames: u64,
    orb_drag_frames: u64,
}

struct Session {
    mode: Mode,
    began: Instant,
    slots: BTreeMap<String, Slot>,
    metrics: Metrics,
    last: Update,
    webview_version: String,
    per_monitor_v2: bool,
    preferences: Preferences,
    daily_tray_ready: bool,
    control: Surface,
    notice: Surface,
    notice_since: Option<Instant>,
    orb_tracking: Arc<AtomicBool>,
    last_daily_host: Option<HostTarget>,
}

struct Shared {
    session: Arc<Mutex<Session>>,
    services: Services,
    ready_path: PathBuf,
    webview_path: PathBuf,
    workbench_layout: Mutex<Value>,
    analytics_settings: Mutex<Value>,
    integration_targets: Vec<(isize, u32)>,
}

#[derive(Default)]
struct PendingTracking {
    ticket: u64,
    latest: Option<Tracking>,
}

impl PendingTracking {
    fn push(&mut self, mut tracking: Tracking) -> Option<u64> {
        if let Some(previous) = self.latest.take() {
            tracking.content_windows.extend(previous.content_windows);
            if tracking.foreground == previous.foreground {
                tracking.geometry = tracking.geometry.or(previous.geometry);
                tracking.pointer = tracking.pointer.or(previous.pointer);
            }
            self.latest = Some(tracking);
            return None;
        }
        self.ticket += 1;
        self.latest = Some(tracking);
        Some(self.ticket)
    }

    fn take(&mut self, ticket: u64) -> Option<Tracking> {
        (ticket == self.ticket).then(|| self.latest.take()).flatten()
    }
}

fn elapsed(started: Instant) -> u64 { started.elapsed().as_millis() as u64 }

fn alias_for(label: &str) -> &str { label.split_once('-').map_or("standalone", |(_, alias)| alias) }

fn surface_mut<'a>(slot: &'a mut Slot, label: &str) -> &'a mut Surface {
    match label.split_once('-').map_or(label, |(kind, _)| kind) {
        "bar" => &mut slot.bar,
        "orb" => &mut slot.orb,
        "workspace" => &mut slot.workspace,
        "companion" => &mut slot.companion,
        _ => &mut slot.panel,
    }
}

fn surface(slot: &Slot, label: &str) -> Surface {
    match label.split_once('-').map(|(kind, _)| kind) {
        Some("bar") => slot.bar,
        Some("orb") => slot.orb,
        Some("workspace") => slot.workspace,
        Some("companion") => slot.companion,
        _ => slot.panel,
    }
}

fn dock_surface(slot: &mut Slot, kind: DockKind) -> &mut Surface {
    match kind { DockKind::Workspace => &mut slot.workspace, DockKind::Companion => &mut slot.companion }
}

fn clear_transient(slot: &mut Slot) {
    slot.panel_open = false;
    slot.panel_focus_ready = false;
    slot.set_orb_expanded(false);
    slot.orb_returns_to_host = false;
    slot.dragging = None;
    slot.native_drag = None;
    orb_keyboard(slot.orb, false);
    hide(slot.panel);
}

fn clear_dock(slot: &mut Slot) {
    hide(slot.workspace);
    hide(slot.companion);
    slot.dock = None;
    slot.dock_origin = None;
    slot.dock_collapsed = false;
}

fn current_dock_focus(slot: &Slot, foreground: isize) -> bool {
    foreground != 0 && same_target(slot.host.as_ref(), slot.dock_origin.as_ref()) && match slot.dock {
        Some(DockKind::Workspace) => foreground == slot.workspace.window,
        Some(DockKind::Companion) => foreground == slot.companion.window,
        None => false,
    }
}

fn visibility(surface: Surface) -> bool {
    surface.window != 0 && unsafe { IsWindowVisible(hwnd(surface.window)) != 0 }
}

fn hide(surface: Surface) {
    if visibility(surface) {
        unsafe { ShowWindow(hwnd(surface.window), SW_HIDE) };
        webviews::set_visible(surface.window, false);
    }
}

fn orb_keyboard(surface: Surface, enabled: bool) {
    if surface.window == 0 { return; }
    unsafe {
        let window = hwnd(surface.window);
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        let no_activate = WS_EX_NOACTIVATE as isize;
        let next = if enabled { style & !no_activate } else { style | no_activate };
        if next != style { SetWindowLongPtrW(window, GWL_EXSTYLE, next); }
    }
}

fn pane_frame(left: i32, top: i32, width: i32, height: i32) -> Frame {
    Frame { left, top, right: left + width, bottom: top + height }
}

fn companion_frame(usable: Frame, work: Frame, dpi: u32, collapsed: bool) -> Option<Frame> {
    let margin = dip(12, dpi);
    let width = dip(if collapsed { 300 } else { 484 }, dpi);
    let available = work.right - usable.right - margin;
    let height = dip(if collapsed { 44 } else { 710 }, dpi).min(usable.height());
    if available < width || height < dip(44, dpi) { return None; }
    let y = (usable.top + dip(96, dpi)).min(usable.bottom - height);
    Some(pane_frame(usable.right + margin, y, width, height))
}

fn companion_layout(usable: Frame, work: Frame, dpi: u32, collapsed: bool) -> Option<Frame> {
    companion_frame(usable, work, dpi, collapsed)
        .or_else(|| (!collapsed).then(|| companion_frame(usable, work, dpi, true)).flatten())
}

fn absolute_frame(surface: Surface) -> Option<Frame> {
    let mut rect: RECT = unsafe { zeroed() };
    (surface.window != 0 && unsafe { GetWindowRect(hwnd(surface.window), &mut rect) != 0 }).then(|| rect.into())
}

fn ensure_shape(surface: &mut Surface, shape: Shape, width: i32, height: i32) -> bool {
    if shape == Shape::Plain { return true; }
    unsafe {
        let region = match shape {
            Shape::Bar(dpi) => CreateRoundRectRgn(0, 0, width, height, dip(16, dpi), dip(16, dpi)),
            Shape::Orb(dpi, expanded, daily) => {
                let center = i32::min(width, height) / 2;
                let radius = dip(if daily { 23 } else { 17 }, dpi);
                let region = CreateEllipticRgn(center - radius, center - radius, center + radius, center + radius);
                if expanded && !region.is_null() {
                    let offset = f64::from(dip(if daily { 45 } else { 39 }, dpi));
                    let radius = dip(if daily { 14 } else { 11 }, dpi);
                    for index in 0..6 {
                        let angle = (f64::from(index) * 60.0 - 90.0).to_radians();
                        let x = center + (offset * angle.cos()).round() as i32;
                        let y = center + (offset * angle.sin()).round() as i32;
                        let petal = CreateEllipticRgn(x - radius, y - radius, x + radius, y + radius);
                        if petal.is_null() || CombineRgn(region, region, petal, RGN_OR) == 0 {
                            if !petal.is_null() { DeleteObject(petal); }
                            DeleteObject(region);
                            return false;
                        }
                        DeleteObject(petal);
                    }
                    if let Some(bounds) = surface.orb_label.filter(|_| daily) {
                        let label = CreateRoundRectRgn(dip(bounds.left,dpi), dip(bounds.top,dpi),
                            dip(bounds.right,dpi), dip(bounds.bottom,dpi), dip(8,dpi), dip(8,dpi));
                        if label.is_null() || CombineRgn(region, region, label, RGN_OR) == 0 {
                            if !label.is_null() { DeleteObject(label); }
                            DeleteObject(region);
                            return false;
                        }
                        DeleteObject(label);
                    }
                }
                region
            }
            Shape::Plain => unreachable!(),
        };
        if region.is_null() { return false; }
        if SetWindowRgn(hwnd(surface.window), region, 1) == 0 {
            DeleteObject(region);
            return false;
        }
    }
    true
}

fn show_at(surface: &mut Surface, frame: Frame, shape: Shape, activate: bool) -> bool {
    if surface.window == 0 || webviews::retiring(surface.window) { return false; }
    let dimensions_changed = surface.frame.width() != frame.width() || surface.frame.height() != frame.height();
    if !surface.region_applied || shape != surface.shape || dimensions_changed {
        surface.region_applied = ensure_shape(surface, shape, frame.width(), frame.height());
        if !surface.region_applied {
            hide(*surface);
            return false;
        }
        surface.shape = shape;
    }
    let window = hwnd(surface.window);
    unsafe {
        if absolute_frame(*surface) != Some(frame)
            && SetWindowPos(window, HWND_TOPMOST, frame.left, frame.top, frame.width(), frame.height(),
                SWP_NOACTIVATE | SWP_NOOWNERZORDER) == 0
        {
            hide(*surface);
            return false;
        }
        if !visibility(*surface) {
            webviews::set_visible(surface.window, true);
            ShowWindow(window, if activate { SW_SHOW } else { SW_SHOWNOACTIVATE });
        }
    }
    surface.frame = frame;
    true
}

fn same_target(left: Option<&HostTarget>, right: Option<&HostTarget>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(old), Some(new)) => old.hwnd == new.hwnd && old.pid == new.pid
            && old.process_start_file_time == new.process_start_file_time
            && old.window_generation == new.window_generation,
        _ => false,
    }
}

fn translated(frame: Frame, dx: i32, dy: i32) -> Frame {
    pane_frame(frame.left + dx, frame.top + dy, frame.width(), frame.height())
}

const MOVE_ONLY: u32 = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER;

fn move_surface(surface: &mut Surface, frame: Frame) -> bool {
    if surface.frame == frame { return false; }
    debug_assert_eq!((surface.frame.width(), surface.frame.height()), (frame.width(), frame.height()));
    if unsafe { SetWindowPos(hwnd(surface.window), std::ptr::null_mut(), frame.left, frame.top, 0, 0, MOVE_ONLY) } == 0 {
        return false;
    }
    surface.frame = frame;
    true
}

fn translate_surfaces(surfaces: [&mut Surface; 3], dx: i32, dy: i32) -> bool {
    if dx == 0 && dy == 0 { return false; }
    let mut visible = surfaces.into_iter().filter(|item| item.region_applied && visibility(**item)).collect::<Vec<_>>();
    if visible.len() < 2 {
        return visible.first_mut().is_some_and(|surface| {
            let frame = translated(surface.frame, dx, dy);
            move_surface(surface, frame)
        });
    }
    unsafe {
        let mut batch = BeginDeferWindowPos(visible.len() as i32);
        for surface in &visible {
            if batch.is_null() { break; }
            let frame = translated(surface.frame, dx, dy);
            batch = DeferWindowPos(batch, hwnd(surface.window), std::ptr::null_mut(), frame.left, frame.top, 0, 0, MOVE_ONLY);
        }
        if !batch.is_null() && EndDeferWindowPos(batch) != 0 {
            for surface in visible { surface.frame = translated(surface.frame, dx, dy); }
            return true;
        }
    }
    let mut moved = false;
    for surface in visible {
        let frame = translated(surface.frame, dx, dy);
        if move_surface(surface, frame) { moved = true; } else { hide(*surface); }
    }
    moved
}

fn translation(old: &HostView, new: &HostView) -> Option<(Frame, i32, i32)> {
    if old.dpi != new.dpi || !same_target(Some(&old.target), Some(&new.target)) { return None; }
    let previous = old.frame?;
    let next = new.frame?;
    let previous_usable = previous.intersect(old.work?)?;
    let usable = next.intersect(new.work?)?;
    let dx = next.left - previous.left;
    let dy = next.top - previous.top;
    (translated(previous, dx, dy) == next && translated(previous_usable, dx, dy) == usable)
        .then_some((usable, dx, dy))
}

fn orb_frame(usable: Frame, dpi: u32, moved: Option<(i32, i32)>, daily: bool) -> Frame {
    let edge = dip(if daily { 144 } else { ORB_EDGE }, dpi);
    let bottom_margin = if daily { 124 } else { 20 };
    let (left, top) = moved.map_or((usable.right - edge - dip(20, dpi), usable.bottom - edge - dip(bottom_margin, dpi)),
        |(x, y)| (usable.left + dip(x, dpi), usable.top + dip(y, dpi)));
    pane_frame(left.clamp(usable.left, (usable.right - edge).max(usable.left)),
        top.clamp(usable.top, (usable.bottom - edge).max(usable.top)), edge, edge)
}

fn orb_ratio(frame: Frame, usable: Frame) -> [u16; 2] {
    let normalize = |offset: i32, span: i32| {
        if span <= 0 { return 0; }
        ((i64::from(offset.clamp(0, span)) * 10_000 + i64::from(span) / 2) / i64::from(span)) as u16
    };
    [normalize(frame.left - usable.left, usable.width() - frame.width()),
        normalize(frame.top - usable.top, usable.height() - frame.height())]
}

fn preferred_orb(usable: Frame, dpi: u32, preferences: &Preferences) -> Frame {
    if let Some([x, y]) = preferences.orb_position_ratio {
        let edge = dip(144, dpi);
        let offset = |span: i32, ratio: u16| ((i64::from((span - edge).max(0)) * i64::from(ratio) + 5000) / 10_000) as i32;
        return pane_frame(usable.left + offset(usable.width(), x), usable.top + offset(usable.height(), y), edge, edge);
    }
    orb_frame(usable, dpi, preferences.orb_position.map(|[x, y]| (x, y)), true)
}

const ORB_LABEL_SPACE: i32 = 208;

fn orb_menu_fits(usable: Frame, dpi: u32) -> bool {
    usable.width() >= dip(370, dpi) && usable.height() >= dip(ORB_LABEL_SPACE + 120, dpi)
}

// Stored positions describe the original 144-DIP orb. Reserve label room
// symmetrically around its center, then keep the entire menu inside the host.
fn orb_window_frame(anchor: Frame, usable: Frame, dpi: u32) -> Frame {
    if !orb_menu_fits(usable,dpi) { return anchor; }
    let edge = dip(ORB_LABEL_SPACE,dpi);
    let left = (anchor.left + anchor.width()/2 - edge/2).clamp(usable.left, usable.right - edge);
    let top = (anchor.top + anchor.height()/2 - edge/2).clamp(usable.top, usable.bottom - edge);
    pane_frame(left, top, edge, edge)
}

fn orb_anchor_frame(window: Frame, dpi: u32) -> Frame {
    let edge = dip(144,dpi);
    pane_frame(window.left + window.width()/2 - edge/2, window.top + window.height()/2 - edge/2, edge, edge)
}

fn orb_occlusion_frame(orb: Frame, dpi: u32, daily: bool, expanded: bool) -> Frame {
    if !daily || expanded { return orb; }
    let center = orb.width().min(orb.height()) / 2;
    let radius = dip(23, dpi);
    pane_frame(orb.left + center - radius, orb.top + center - radius, radius * 2, radius * 2)
}

fn panel_frame(usable: Frame, dpi: u32, daily: bool, menu: bool) -> Frame {
    let width = dip(if daily && menu { 282 } else if daily { 484 } else { PANEL_WIDTH }, dpi).min(usable.width());
    let height = dip(if daily && menu { 402 } else if daily { DAILY_PANEL_HEIGHT } else { PANEL_HEIGHT }, dpi).min(usable.height());
    let left = (usable.right - dip(14, dpi) - width).max(usable.left);
    let top = (usable.top + dip(128, dpi)).min(usable.bottom - height);
    pane_frame(left, top, width, height)
}

fn record_invalidation(metrics: &mut Metrics, alias: &str, generation: u64, cause: &str, began: Instant) {
    if metrics.invalidations.len() < 12000 {
        metrics.invalidations.push(json!({
            "windowAlias": alias, "bindingGeneration": generation, "cause": cause,
            "atMs": elapsed(began), "atUnixMs": unix_millis(),
        }));
    } else {
        metrics.invalidations_dropped += 1;
    }
}

fn notify_invalidations(app: &AppHandle, invalidations: Vec<(String, u64)>) {
    for (alias, generation) in invalidations {
        let shared = app.state::<Shared>();
        {
            let session = shared.session.lock().unwrap();
            let slot = &session.slots[&alias];
            if slot.binding_generation != generation { continue; }
            if session.mode == Mode::Daily {
                let foreground = unsafe { GetForegroundWindow() } as isize;
                let target = slot.host.as_ref().filter(|host| slot.usable.is_some()
                    && daily_identity_focus(slot, host.hwnd, foreground)
                    && (foreground != slot.orb.window || slot.orb_returns_to_host)
                    && [slot.bar, slot.orb, slot.panel, slot.companion, slot.workspace].into_iter().any(visibility));
                shared.services.window_changed(&alias, target, generation);
            }
        }
        let script = format!("window.dispatchEvent(new CustomEvent('ccv-binding-invalidated', {{ detail: {generation} }}));");
        for kind in ["bar", "orb", "panel", "workspace", "companion"] {
            if let Some(window) = app.get_webview_window(&format!("{kind}-{alias}")) {
                let _ = window.eval(&script);
            }
        }
    }
}

fn daily_host<'a>(views: &'a [HostView], foreground: isize, owned_host: Option<isize>, last: Option<&HostTarget>) -> Option<&'a HostView> {
    let visible = |view: &&HostView| view.dpi != 0 && view.frame.zip(view.work).is_some_and(|(frame, work)| frame.intersect(work).is_some());
    views.iter().filter(visible).min_by_key(|view| {
        if view.target.hwnd == foreground || owned_host == Some(view.target.hwnd) { 0 }
        else if same_target(last, Some(&view.target)) { 1 }
        else { 2 }
    })
}

fn daily_identity_focus(slot: &Slot, host: isize, foreground: isize) -> bool {
    foreground != 0 && (foreground == host
        || foreground == slot.bar.window
        || (slot.panel_open && foreground == slot.panel.window)
        || ((slot.expanded || slot.native_drag.is_some()) && foreground == slot.orb.window)
        || current_dock_focus(slot, foreground))
}

fn apply_update(session: &mut Session, mut update: Update) -> Vec<(String, u64)> {
    // A queued WinEvent snapshot can precede a focus change initiated on this UI thread.
    update.foreground = unsafe { GetForegroundWindow() } as isize;
    let foreground_scope = if update.foreground == 0 { "none" } else if update.windows.iter()
        .any(|view| view.target.hwnd == update.foreground) { "registered-host" }
        else if session.slots.values().any(|slot| slot.panel.window == update.foreground) { "owned-panel" }
        else if session.slots.values().any(|slot| slot.bar.window == update.foreground) { "owned-bar" }
        else if session.slots.values().any(|slot| slot.orb.window == update.foreground) { "owned-orb" }
        else if session.slots.values().any(|slot| slot.workspace.window == update.foreground) { "owned-workspace" }
        else if session.slots.values().any(|slot| slot.companion.window == update.foreground) { "owned-companion" }
        else { "other" };
    let own: Vec<_> = session.slots.values().flat_map(|slot| [
        slot.bar.window, slot.orb.window, slot.panel.window, slot.workspace.window, slot.companion.window,
    ]).chain([session.control.window, session.notice.window]).collect();
    session.metrics.win_events = update.events_seen;
    session.metrics.hooks = update.hooks;
    let mut invalidations = Vec::new();
    let daily = session.mode == Mode::Daily;
    let daily_selected = if daily {
        let owned_host = session.slots.values().find_map(|slot| {
            let host = slot.host.as_ref()?.hwnd;
            (update.foreground != host && daily_identity_focus(slot, host, update.foreground)).then_some(host)
        });
        daily_host(&update.windows, update.foreground, owned_host, session.last_daily_host.as_ref())
            .map(|view| {
                if update.foreground == view.target.hwnd || owned_host == Some(view.target.hwnd) {
                    session.last_daily_host = Some(view.target.clone());
                }
                view.target.hwnd
            })
    } else { None };
    for (alias, slot) in &mut session.slots {
        if session.mode == Mode::Standalone { continue; }
        let view = update.windows.iter().find(|view| &view.target.alias == alias);
        let next = view.map(|view| &view.target);
        let changed_host = !same_target(slot.host.as_ref(), next);
        let identity_active = daily && next.is_some_and(|host| daily_identity_focus(slot, host.hwnd, update.foreground));
        let lost_identity_focus = slot.identity_active && !identity_active;
        if changed_host {
            hide(slot.bar);
            hide(slot.orb);
            hide(slot.panel);
            hide(slot.companion);
            slot.host = next.cloned();
            slot.panel_open = false;
            slot.panel_focus_ready = false;
            slot.panel_returns_to_host = false;
            slot.orb_returns_to_host = false;
            slot.caption_probe = None;
            slot.surface_states.clear();
            if slot.dock.is_none() {
                slot.route = "context";
                slot.view_state = Value::Null;
            }
            slot.set_orb_expanded(false);
            if daily { orb_keyboard(slot.orb, false); }
            slot.dragging = None;
            slot.native_drag = None;
            slot.dragged = None;
            slot.last_anchor = None;
        }
        let changed_content = next.is_some_and(|target| update.content_windows.contains(&target.hwnd));
        let foreground_entry = next.is_some_and(|target|
            update.foreground == target.hwnd && session.last.foreground != target.hwnd
                && !own.contains(&session.last.foreground));
        let old_status = slot.status;
        if daily && next.is_some_and(|target| update.foreground == target.hwnd)
            && session.last.foreground == slot.panel.window {
            slot.panel_open = false;
            slot.panel_returns_to_host = false;
        }
        if daily && (update.pointer_press == next.map(|target| target.hwnd) && update.pointer_press.is_some()
            || session.last.foreground == slot.orb.window && update.foreground != slot.orb.window && slot.dragging.is_none() && slot.native_drag.is_none()) {
            slot.set_orb_expanded(false);
            slot.orb_returns_to_host = false;
            orb_keyboard(slot.orb, false);
        }
        let old_dpi = slot.dpi;
        let old_frame = slot.bar.frame;
        slot.dpi = view.map_or(0, |view| view.dpi);
        slot.raw_caption_frame = view.and_then(|view| view.frame);
        slot.dock_work = view.and_then(|view| view.work);
        let usable = view.and_then(|view| view.frame?.intersect(view.work?));
        let changed_availability = slot.usable.is_some() != usable.is_some();
        let cause = if changed_host { Some("host-instance") }
            else if changed_content { Some("host-content") }
            else if foreground_entry { Some("foreground") }
            else if lost_identity_focus { Some("foreground-left") }
            else if changed_availability { Some("availability") }
            else { None };
        if let Some(cause) = cause {
            slot.binding_generation += 1;
            record_invalidation(&mut session.metrics, alias, slot.binding_generation, cause, session.began);
            invalidations.push((alias.clone(), slot.binding_generation));
        }
        slot.usable = usable;
        let allow_passive = update.foreground != session.control.window
            && next.is_some_and(|host| daily_selected == Some(host.hwnd));
        slot.status = position(slot, view.map_or("host-unavailable", |view| view.state), update.foreground, &own, daily, allow_passive, &session.preferences);
        slot.identity_active = identity_active;
        if old_status != slot.status || old_dpi != slot.dpi || old_frame != slot.bar.frame {
            if session.metrics.timeline.len() < 1000 {
                session.metrics.timeline.push(json!({
                    "alias": alias, "status": slot.status, "dpi": slot.dpi, "atMs": elapsed(session.began),
                    "barWidthPx": slot.bar.frame.width(), "barHeightPx": slot.bar.frame.height(),
                    "generation": slot.host.as_ref().map_or(0, |host| host.window_generation),
                    "foregroundScope": foreground_scope,
                }));
            }
        }
    }
    if daily && session.preferences.orb_position_ratio.is_none() && session.preferences.orb_position.is_some() {
        if let Some(slot) = session.slots.values().find(|slot| slot.host.as_ref().is_some_and(|host| Some(host.hwnd) == daily_selected)) {
            if let Some(usable) = slot.usable.filter(|_| slot.dpi != 0) {
                let mut next = session.preferences.clone();
                next.orb_position_ratio = Some(orb_ratio(preferred_orb(usable, slot.dpi, &next), usable));
                next.orb_position = None;
                if next.save(&preferences_path()).is_ok() { session.preferences = next; }
            }
        }
    }
    session.last = update;
    session.last.content_windows.clear();
    session.last.pointer_press = None;
    session.orb_tracking.store(session.slots.values().any(|slot| slot.native_drag.is_some()), Ordering::Relaxed);
    invalidations
}

fn apply_tracking(session: &mut Session, tracking: Tracking) -> Vec<(String, u64)> {
    session.metrics.win_events = tracking.events_seen;
    let foreground = unsafe { GetForegroundWindow() } as isize;
    let mut invalidations = Vec::new();
    for (alias, slot) in &mut session.slots {
        if slot.host.as_ref().is_some_and(|target| tracking.content_windows.contains(&target.hwnd)) {
            slot.binding_generation += 1;
            record_invalidation(&mut session.metrics, alias, slot.binding_generation, "host-content", session.began);
            invalidations.push((alias.clone(), slot.binding_generation));
        }
    }
    if let Some(new) = tracking.geometry.filter(|view| view.target.hwnd == foreground && foreground == tracking.foreground) {
        if let (Some(old), Some(slot)) = (session.last.windows.iter_mut().find(|old| old.target.alias == new.target.alias),
            session.slots.get_mut(&new.target.alias))
        {
            if let Some((usable, dx, dy)) = translation(old, &new) {
                if matches!(slot.status, "visible" | "panel-active") && translate_surfaces([&mut slot.bar, &mut slot.orb, &mut slot.panel], dx, dy) {
                    session.metrics.fast_follow_frames += 1;
                }
                if slot.dock == Some(DockKind::Companion) && visibility(slot.companion) {
                    if let Some(frame) = companion_layout(usable, new.work.unwrap_or(usable), new.dpi, slot.dock_collapsed)
                        .filter(|frame| slot.companion.frame.width() == frame.width() && slot.companion.frame.height() == frame.height()) {
                        let _ = move_surface(&mut slot.companion, frame);
                    } else { hide(slot.companion); }
                }
                slot.usable = Some(usable);
                slot.dock_work = new.work;
                *old = new;
            } else if same_target(slot.host.as_ref(), Some(&new.target)) {
                // A DPI, resize or viewport change cannot reuse the previous layout.
                hide(slot.bar);
                hide(slot.orb);
                hide(slot.panel);
                hide(slot.companion);
            }
        }
    }
    if let Some((point, pressed, sampled)) = tracking.pointer {
        if let Some(alias) = session.slots.iter().find(|(_, slot)| slot.native_drag.as_ref()
            .is_some_and(|drag| sampled >= drag.began)).map(|(alias, _)| alias.clone()) {
            let slot = session.slots.get_mut(&alias).unwrap();
            if pressed {
                if track_native_orb(slot, point, foreground) { session.metrics.orb_drag_frames += 1; }
            } else if finish_native_orb(slot, point, foreground, &mut session.preferences).unwrap_or(false) {
                let update = session.last.clone();
                invalidations.extend(apply_update(session, update));
            } else {
                session.orb_tracking.store(false, Ordering::Relaxed);
            }
        }
    }
    invalidations
}

fn rail_placement(slot: &mut Slot, usable: Frame, dpi: u32, daily: bool, preferences: &Preferences, own: &[isize], covered: Option<Frame>) -> (&'static str, Frame) {
    if !daily {
        let width = dip(BAR_WIDTH, dpi).min(usable.width() - dip(28, dpi));
        return ("complete", pane_frame(usable.right - dip(14, dpi) - width, usable.top + dip(82, dpi), width, dip(BAR_HEIGHT, dpi)));
    }
    let hidden = ("hidden", Frame::default());
    if preferences.bar_mode == "hidden" { return hidden; }
    let (Some(raw), Some(host)) = (slot.raw_caption_frame, slot.host.as_ref()) else { return hidden; };
    let key = (raw.width(), dpi, usable.left - raw.left, raw.right - usable.right, usable.top - raw.top, preferences.bar_offset);
    let to_screen = |frame: Frame| translated(frame, raw.left, raw.top);
    let Some(area) = caption_area(raw, usable, dpi) else { return hidden; };
    let mut occupied = host::occluding_frames(host.hwnd, own, area);
    if slot.panel_open && visibility(slot.panel) { occupied.push(slot.panel.frame); }
    occupied.extend(covered);
    let gaps = caption_gaps(area, dpi, preferences.bar_offset[1], &occupied);
    let relative_gaps: Vec<_> = gaps.iter().map(|(left,right)| (left - raw.left, right - raw.left)).collect();
    let logical = logical_width(usable,dpi);
    let (target, desired) = preferred_rail(&preferences.bar_mode, logical, slot.bar_variant, dpi);
    let place = |band: Frame| title_bar(&preferences.bar_mode, logical, band, dpi, preferences.bar_offset, &occupied, slot.bar_variant);
    let now = Instant::now();
    let first = slot.caption_probe.is_none();
    let probe = slot.caption_probe.get_or_insert_with(|| CaptionProbe {
        key, band: None, survey: CaptionSurvey::default(), started: now, attempted: now,
        verified: now, gaps: Vec::new(), resume: false,
    });
    let geometry_changed = probe.key != key;
    let refresh = geometry_changed || now.duration_since(probe.started) >= Duration::from_secs(6);
    let displaced = probe.gaps != relative_gaps
        && probe.band.map(to_screen).and_then(place).is_none_or(|(variant, _)| variant != target);
    let retry = (probe.resume || displaced) && now.duration_since(probe.attempted) >= Duration::from_millis(500);
    if first || refresh || retry {
        let known = probe.band.filter(|_| !geometry_changed && probe.verified.elapsed() < Duration::from_secs(32)).map(to_screen);
        if refresh {
            probe.survey = CaptionSurvey::default();
            probe.started = now;
            probe.key = key;
        }
        let measurement = probe.survey.measure(host.hwnd, area, dpi, &gaps, known, desired);
        probe.band = measurement.band.map(|frame| translated(frame, -raw.left, -raw.top));
        probe.attempted = Instant::now();
        if measurement.observed { probe.verified = probe.attempted; }
        probe.resume = measurement.resume;
        probe.gaps = relative_gaps;
    }
    let Some(band) = probe.band.map(to_screen) else { return hidden; };
    place(band).unwrap_or(hidden)
}

fn position(slot: &mut Slot, status: &'static str, foreground: isize, own: &[isize], daily: bool, allow_passive: bool, preferences: &Preferences) -> &'static str {
    let hide_nonpanel = |slot: &Slot| { hide(slot.bar); hide(slot.orb); };
    let hide_all = |slot: &Slot| { hide_nonpanel(slot); hide(slot.panel); };
    let Some(usable) = slot.usable.filter(|_| slot.dpi != 0) else {
        hide_all(slot);
        hide(slot.companion);
        return status;
    };
    let host = slot.host.as_ref().unwrap().hwnd;
    let dpi = slot.dpi;
    let active = if daily { daily_identity_focus(slot, host, foreground) }
        else { foreground == host || foreground == slot.panel.window };
    if daily && slot.dock == Some(DockKind::Workspace) && foreground == slot.workspace.window {
        hide_all(slot);
        return "workspace-active";
    }
    if !active {
        hide(slot.companion);
        if !daily || !allow_passive {
            hide_all(slot);
            if !daily { return "unfocused"; }
        }
        slot.panel_open = false;
        slot.panel_focus_ready = false;
        slot.panel_returns_to_host = false;
        slot.set_orb_expanded(false);
        slot.orb_returns_to_host = false;
        slot.native_drag = None;
        orb_keyboard(slot.orb, false);
        if !allow_passive { return "unfocused"; }
    }
    if slot.native_drag.as_ref().is_some_and(|drag| drag.moved) { return "visible"; }
    let companion = if daily && active && slot.dock == Some(DockKind::Companion)
        && same_target(slot.host.as_ref(), slot.dock_origin.as_ref())
    {
        let frame = companion_layout(usable, slot.dock_work.unwrap_or(usable), dpi, slot.dock_collapsed)
            .filter(|&frame| !host::obscured(host, own, frame) && show_at(&mut slot.companion, frame, Shape::Plain, false));
        if frame.is_none() { hide(slot.companion); }
        frame
    } else { hide(slot.companion); None };
    let panel_status = if slot.panel_open {
        let frame = panel_frame(usable, dpi, daily, is_menu(slot.route));
        let state = if show_at(&mut slot.panel, frame, Shape::Plain, false) { "panel-active" } else { "panel-failed" };
        if !daily {
            hide_nonpanel(slot);
            return state;
        }
        Some(state)
    } else {
        hide(slot.panel);
        None
    };
    if usable.width() < dip(128, dpi) || usable.height() < dip(122, dpi) {
        hide_nonpanel(slot);
        return panel_status.unwrap_or("insufficient-space");
    }
    let (variant, bar) = rail_placement(slot, usable, dpi, daily, preferences, own, companion);
    slot.bar_variant = variant;
    let width = bar.width();
    let orb = if daily {
        if !orb_menu_fits(usable,dpi) && slot.expanded {
            slot.set_orb_expanded(false);
            orb_keyboard(slot.orb, false);
        }
        orb_window_frame(preferred_orb(usable, dpi, preferences), usable, dpi)
    } else { orb_frame(usable, dpi, slot.dragged, false) };
    let rail_occluded = !daily && width > 0 && host::obscured(host, own, bar);
    if rail_occluded && !daily {
        hide_nonpanel(slot);
        return "occluded";
    }
    if !slot.bar.ready && !daily {
        hide_nonpanel(slot);
        return "webview-loading";
    }
    let rail_shown = if width == 0 || rail_occluded || !slot.bar.ready { hide(slot.bar); false }
        else { show_at(&mut slot.bar, bar, Shape::Bar(dpi), false) };
    if !rail_shown && !daily && width > 0 {
        hide(slot.orb);
        return "bar-placement-failed";
    }
    let error = rail_shown.then(|| absolute_frame(slot.bar)).flatten().map(|frame| {
        f64::from((frame.right - bar.right).abs().max((frame.top - bar.top).abs())) * 96.0 / f64::from(dpi)
    });
    if let Some(error) = error {
        let stable = match slot.last_anchor {
            Some((last_frame, last_dpi, since)) if last_frame == bar && last_dpi == dpi =>
                since.elapsed() >= Duration::from_millis(150),
            _ => {
                slot.last_anchor = Some((bar, dpi, Instant::now()));
                false
            }
        };
        if stable {
            slot.anchor_samples += 1;
            slot.anchor_max_dip = slot.anchor_max_dip.max(error);
        } else {
            slot.transition_samples += 1;
            slot.transition_max_dip = slot.transition_max_dip.max(error);
        }
    }
    let orb_hitbox = orb_occlusion_frame(orb, dpi, daily, slot.expanded);
    let panel_covers_orb = panel_status == Some("panel-active") && slot.panel.frame.intersect(orb_hitbox).is_some();
    let orb_shown = if (!daily || preferences.orb_visible) && slot.orb.ready && usable.width() >= orb.width() && usable.height() >= orb.height() + dip(120, dpi)
        && !panel_covers_orb && companion.is_none_or(|frame| frame.intersect(orb_hitbox).is_none())
        && !host::obscured(host, own, orb_hitbox)
    {
        show_at(&mut slot.orb, orb, Shape::Orb(dpi, slot.expanded, daily), false)
    } else {
        hide(slot.orb);
        false
    };
    if companion.is_some() { "companion-active" }
    else if let Some(state) = panel_status { state }
    else if active && (rail_shown || orb_shown || !daily) { "visible" }
    else if active && rail_occluded { "occluded" }
    else if active { "surfaces-hidden" }
    else if rail_shown || orb_shown { "passive-visible" }
    else { "passive-hidden" }
}

fn logical_width(frame: Frame, dpi: u32) -> i32 {
    (i64::from(frame.width()) * 96 / i64::from(dpi.max(1))) as i32
}

#[cfg(test)]
mod movement_tests {
    use super::*;

    fn host(frame: Frame, work: Frame, dpi: u32) -> HostView {
        HostView {
            target: HostTarget { alias: "A".into(), hwnd: 80, pid: 19, process_start_file_time: 10, window_generation: 2 },
            frame: Some(frame), work: Some(work), dpi, state: "visible",
        }
    }

    #[test]
    fn companion_has_no_overlap_fallback() {
        let host = Frame { left: 60, top: 35, right: 1260, bottom: 965 };
        let monitor = Frame { left: 0, top: 0, right: 2400, bottom: 980 };
        let outside = companion_frame(host, monitor, 120, false).unwrap();
        assert_eq!(outside.width(), dip(484,120));
        assert_eq!(outside.left, host.right + dip(12,120));
        assert_eq!(outside.height(), dip(710,120));
        assert!(outside.intersect(host).is_none());
        assert!(companion_frame(host, Frame { right: 1320, ..monitor }, 120, true).is_none());
        let summary = companion_frame(host, Frame { right: 1720, ..monitor }, 120, true).unwrap();
        assert_eq!(summary.height(), dip(44,120));
        assert!(summary.intersect(host).is_none());
        assert!(companion_frame(host, Frame { right: 1720, ..monitor }, 120, false).is_none());
        assert_eq!(companion_layout(host, Frame { right: 1720, ..monitor }, 120, false), Some(summary));
        assert_eq!(companion_layout(host, Frame { right: 1320, ..monitor }, 120, false), None);
    }

    #[test]
    fn m3_handoff_binds_filters_turn_and_scroll_without_adopting_unrelated_window() {
        let view = host(Frame {left:0,top:0,right:1100,bottom:850}, Frame {left:0,top:0,right:1920,bottom:1040},96);
        let state = json!({"filters":{"source":"desktop"},"selectedTurn":"t-1","scroll":{"analytics":52},"analytics":{"status":"all"}});
        assert_eq!(bounded_view_state(state.clone()), Ok(state));
        assert!(bounded_view_state(json!({"hostHwnd":"80"})).is_err());
        assert!(bounded_view_state(json!({"scroll":"x".repeat(9000)})).is_err());
        let slot = Slot { host: Some(view.target.clone()), dock_origin: Some(view.target.clone()),
            dock: Some(DockKind::Workspace), workspace: Surface {window: 91, ..Surface::default()}, ..Slot::default() };
        assert!(current_dock_focus(&slot,91));
        let replacement = Slot { host: Some(HostTarget {window_generation:3, ..view.target}), ..slot };
        assert!(!current_dock_focus(&replacement,91));
        assert_eq!(compact_route(dock_route("insights").unwrap()), "tokens");
        assert_eq!(compact_route(dock_route("turn-detail").unwrap()), "history");
        assert!(!scope_view(&replacement, "A", None, &Value::Null)["bound"].as_bool().unwrap());
    }

    #[test]
    fn fast_follow_reuses_only_pure_translation() {
        let work = pane_frame(0, 0, 1600, 900);
        let old = host(pane_frame(280, 100, 1010, 680), work, 120);
        let moving = host(pane_frame(260, 110, 1010, 680), work, 120);
        assert_eq!(translation(&old, &moving), Some((moving.frame.unwrap(), -20, 10)));
        assert!(translation(&old, &host(pane_frame(-3, 110, 1010, 680), work, 120)).is_none());
        assert!(translation(&old, &host(pane_frame(260, 110, 1009, 680), work, 120)).is_none());
        assert!(translation(&old, &host(moving.frame.unwrap(), work, 144)).is_none());
        let mut replaced = moving;
        replaced.target.window_generation += 1;
        assert!(translation(&old, &replaced).is_none());
    }

    #[test]
    fn native_orb_clamps_every_frame_and_reuses_relative_landing() {
        let clip = pane_frame(230, 100, 1000, 800);
        let drag = NativeDrag { began: Instant::now(), started: POINT { x: 490, y: 330 }, initial: pane_frame(400, 240, 180, 180), moved: true };
        let edge = orb_landing(&drag, POINT { x: 0, y: 1900 }, clip);
        assert_eq!(orb_ratio(edge, clip), [0, 10_000]);
        let prefs = Preferences { orb_position_ratio: Some([5_000, 5_000]), ..Preferences::default() };
        assert_eq!(preferred_orb(clip, 120, &prefs), pane_frame(640, 410, 180, 180));
        assert!(preferred_orb(clip, 120, &Preferences::default()).bottom <= clip.bottom - dip(124,120));
    }

    #[test]
    fn passive_selection_prefers_active_then_last_visible_verified_host() {
        let work = pane_frame(0, 0, 1600, 900);
        let a = host(pane_frame(100, 100, 700, 680), work, 120);
        let mut b = host(pane_frame(800, 100, 700, 680), work, 120);
        b.target.alias = "B".into();
        b.target.hwnd = 81;
        let views = [a, b];
        assert_eq!(daily_host(&views, 80, None, Some(&views[1].target)).unwrap().target.hwnd, 80);
        assert_eq!(daily_host(&views, 900, Some(81), Some(&views[0].target)).unwrap().target.hwnd, 81);
        assert_eq!(daily_host(&views, 900, None, Some(&views[1].target)).unwrap().target.hwnd, 81);
        let mut views = views;
        views[1].frame = None;
        assert_eq!(daily_host(&views, 900, None, Some(&views[1].target)).unwrap().target.hwnd, 80);
        assert!(!daily_identity_focus(&Slot::default(), 80, 900));
    }

    #[test]
    fn collapsed_daily_orb_checks_only_its_native_center_footprint() {
        let frame = pane_frame(290, 110, 180, 180);
        assert_eq!(orb_occlusion_frame(frame, 120, true, false), pane_frame(351, 171, 58, 58));
        assert_eq!(orb_occlusion_frame(frame, 120, true, true), frame);
        assert_eq!(orb_occlusion_frame(frame, 120, false, false), frame);
    }

    #[test]
    fn orb_labels_fit_at_host_edges_and_share_the_rendered_hit_region() {
        use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, PtInRegion};
        for dpi in [96,120,144] {
            let host = pane_frame(-1350, -190, dip(1060,dpi), dip(750,dpi));
            let edge = dip(144,dpi);
            for (x,y) in [(host.left,host.top), (host.right-edge,host.bottom-edge)] {
                let anchor = pane_frame(x,y,edge,edge);
                let window = orb_window_frame(anchor,host,dpi);
                assert_eq!(window.intersect(host),Some(window));
                assert_eq!(orb_window_frame(orb_anchor_frame(window,dpi),host,dpi),window);
            }
            let class = "STATIC\0".encode_utf16().collect::<Vec<_>>();
            let n = dip(ORB_LABEL_SPACE,dpi);
            unsafe {
                let window = CreateWindowExW(WS_EX_NOACTIVATE, class.as_ptr(), std::ptr::null(), WS_POPUP,
                    0,0,n,n,std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null());
                assert!(!window.is_null());
                let mut orb = Surface {window:window as isize,..Surface::default()};
                let shape = Shape::Orb(dpi,true,true);
                let region = CreateRectRgn(0,0,0,0);
                let label = pane_frame(17,43,68,19);
                for visible in [false,true,false] {
                    orb.orb_label = visible.then_some(label);
                    assert!(ensure_shape(&mut orb,shape,n,n));
                    assert!(GetWindowRgn(window,region) > 0);
                    assert_eq!(PtInRegion(region,dip(40,dpi),dip(50,dpi)) != 0, visible);
                    assert_ne!(PtInRegion(region,n/2,n/2),0);
                    assert_eq!(PtInRegion(region,dip(10,dpi),dip(10,dpi)),0);
                }
                let mut slot = Slot {orb, expanded:true, ..Slot::default()};
                slot.orb.orb_label = Some(label);
                slot.orb.region_applied = true;
                clear_transient(&mut slot);
                assert!(!slot.expanded);
                assert!(slot.orb.orb_label.is_none() && !slot.orb.region_applied);
                slot.set_orb_expanded(true);
                assert!(ensure_shape(&mut slot.orb,shape,n,n));
                assert!(GetWindowRgn(window,region) > 0);
                assert_eq!(PtInRegion(region,dip(40,dpi),dip(50,dpi)),0,
                    "a native reopen must exclude the old caption before the next WebView update");
                DeleteObject(region);
                DestroyWindow(window);
            }
        }
    }

    #[test]
    fn queued_motion_uses_latest_pointer_and_keeps_content_invalidations() {
        let mut mailbox = PendingTracking::default();
        let now = Instant::now();
        let ticket = mailbox.push(Tracking { foreground: 80, geometry: None, events_seen: 7,
            pointer: Some((POINT { x: 10, y: 20 }, true, now)), content_windows: [80].into_iter().collect() }).unwrap();
        assert!(mailbox.push(Tracking { foreground: 80, geometry: None, events_seen: 9,
            pointer: Some((POINT { x: 45, y: 50 }, false, now)), content_windows: [56].into_iter().collect() }).is_none());
        let frame = mailbox.take(ticket).unwrap();
        assert!(frame.content_windows.contains(&80) && frame.content_windows.contains(&56));
        assert_eq!(frame.events_seen, 9);
        assert_eq!(frame.pointer.map(|(point, pressed, _)| (point.x, point.y, pressed)), Some((45, 50, false)));
        assert!(mailbox.take(ticket).is_none());
    }

    #[test]
    fn move_only_preserves_native_size_shape_and_visibility() {
        struct TestWindow(isize);
        impl Drop for TestWindow {
            fn drop(&mut self) { unsafe { DestroyWindow(hwnd(self.0)) }; }
        }
        let host_class = "STATIC\0".encode_utf16().collect::<Vec<_>>();
        let none = std::ptr::null_mut();
        let window = TestWindow(unsafe { CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            host_class.as_ptr(), std::ptr::null(), WS_POPUP, 100, 130, 144, 144, none, none, none, std::ptr::null()) } as isize);
        assert_ne!(window.0, 0);
        let frame = pane_frame(100, 130, 144, 144);
        let mut surface = Surface { window: window.0, frame, shape: Shape::Orb(96, false, true), ..Surface::default() };
        let shape = surface.shape;
        surface.region_applied = ensure_shape(&mut surface, shape, 144, 144);
        assert!(surface.region_applied);
        let next = translated(frame, 17, -10);
        assert!(move_surface(&mut surface, next));
        assert_eq!(absolute_frame(surface), Some(next));
        assert!(is_region_active(surface));
        assert!(!visibility(surface));
    }
}

fn is_menu(route: &str) -> bool { matches!(route, "more" | "orb-menu") }

fn dock_route(route: &str) -> Option<&'static str> {
    ["context", "workbench", "overview", "speed", "quota", "analytics", "usage", "diagnostics", "turns",
        "turn-detail", "tokens", "requests", "models", "history", "cache", "settings", "cli", "more", "orb-menu", "insights"]
        .into_iter().find(|allowed| *allowed == route)
}

fn compact_route(route: &'static str) -> &'static str {
    match route {
        "analytics" | "usage" | "insights" => "tokens",
        "diagnostics" | "turns" | "turn-detail" => "history",
        "workbench" | "overview" => "context",
        _ => route,
    }
}

fn bounded_view_state(value: Value) -> Result<Value, String> {
    const KEYS: &[&str] = &["filters", "selectedTurn", "scroll", "analytics", "diagnosticTab", "route", "clickSource", "usageView", "costMode", "page", "surface"];
    let valid = value.as_object().is_some_and(|state| state.len() <= KEYS.len() && state.keys().all(|key| KEYS.contains(&key.as_str())));
    if !valid || value.to_string().len() > 8192 { return Err("view-state-invalid".into()); }
    Ok(value)
}

#[tauri::command]
fn gate_surface_state(window: WebviewWindow, shared: State<'_, Shared>, state: Option<Value>, route: Option<String>,
    host_generation: Option<u64>) -> Result<Value, String> {
    let label = window.label();
    let kind = match label.split_once('-').map(|(kind, _)| kind) {
        Some("panel") => "panel",
        Some("workspace") => "workspace",
        Some("companion") => "companion",
        _ => return Err("unknown-surface".into()),
    };
    let route = route.as_deref().map(|route| dock_route(route).ok_or("unknown-route")).transpose()?;
    let native = window.hwnd().map_err(|_| "viewer-window-unavailable")?.0 as isize;
    let mut session = shared.session.lock().unwrap();
    if session.mode != Mode::Daily { return Err("daily-mode-required".into()); }
    let slot = session.slots.get_mut(alias_for(label)).ok_or("unknown-surface")?;
    if native == 0 || surface(slot, label).window != native { return Err("viewer-window-unavailable".into()); }
    if let Some(state) = state {
        let generation = slot.host.as_ref().map_or(0, |host| host.window_generation);
        let old_dock = kind != "panel" && slot.dock_origin.is_some()
            && !same_target(slot.dock_origin.as_ref(), slot.host.as_ref());
        if host_generation != Some(generation) || old_dock { return Err("source-window-unavailable".into()); }
        let state = bounded_view_state(state)?;
        let route = route.or_else(|| dock_route(slot.route));
        slot.surface_states.insert(kind, SavedSurfaceState { route, state });
    }
    Ok(slot.surface_states.get(kind).map_or_else(|| json!({"state":null,"route":null}),
        |saved| json!({"state":saved.state,"route":saved.route})))
}

fn scope_view(slot: &Slot, alias: &str, target: Option<&HostTarget>, identity: &Value) -> Value {
    let status = identity["status"].as_str().unwrap_or("unknown");
    json!({
        "alias": target.map(|_| alias), "status": status,
        "windowGeneration": target.map_or(0, |host| host.window_generation),
        "bindingGeneration": slot.binding_generation, "bound": matches!(status, "bound" | "pinned"),
        "mode": "host-window", "paneScope": "unknown",
    })
}

#[tauri::command]
fn gate_snapshot(window: WebviewWindow, shared: State<'_, Shared>) -> Value {
    let (value, host, generation, mode, shown) = {
        let session = shared.session.lock().unwrap();
        let alias = alias_for(window.label());
        let slot = &session.slots[alias];
        let shown = visibility(surface(slot, window.label()));
        let value = json!({
            "mode": session.mode.name(), "windowAlias": alias, "status": slot.status,
            "generation": slot.host.as_ref().map_or(0, |host| host.window_generation),
            "hostGeneration": slot.host.as_ref().map_or(0, |host| host.window_generation),
            "bindingGeneration": slot.binding_generation, "dpi": slot.dpi,
            "visibleSamples": slot.anchor_samples, "maxAnchorErrorDip": slot.anchor_max_dip,
            "expanded": slot.expanded, "webviewVersion": session.webview_version,
            "surfaceVisible": shown,
            "evidenceMode": shared.services.evidence_mode(),
                "preferences": session.preferences,
                "barMode": if session.mode == Mode::Daily { slot.bar_variant } else { "complete" },
                "route": compact_route(slot.route),
                "workbenchEnabled": session.mode == Mode::Daily,
                "summaryPinned": slot.summary_pinned,
                "viewState": if shown && window.label().starts_with("panel-") { slot.view_state.clone() } else { Value::Null },
                "surfaceHandoff": slot.handoff_surface == Some("panel"),
                "scope": scope_view(slot, alias, slot.host.as_ref(), &Value::Null),
                "companionNeedsSpace": needs_companion_space(slot),
                "orbNarrow": slot.usable.is_some_and(|bounds| !orb_menu_fits(bounds, slot.dpi)),
                "hostTheme": slot.host.as_ref().and_then(host::dark_theme),
        });
        let collect = slot.usable.is_some() && (session.mode != Mode::Daily || (shown && slot.host.as_ref().is_some_and(|host| {
            let foreground = unsafe { GetForegroundWindow() } as isize;
            daily_identity_focus(slot, host.hwnd, foreground) && (foreground != slot.orb.window || slot.orb_returns_to_host)
        })));
        (value, slot.host.clone().filter(|_| collect), slot.binding_generation, session.mode, shown)
    };
    let host = if mode.supplies_identity() { host.as_ref() } else { None };
    let mut value = value;
    let identity = shared.services.snapshot(host, generation);
    let latest = shared.session.lock().unwrap().slots[alias_for(window.label())].binding_generation;
    value["identity"] = if generation == latest { identity }
        else { json!({"status": "unknown", "reason": "binding-generation-moved", "bindingGeneration": latest}) };
    if mode == Mode::Daily && shown && !shared.services.evidence_mode() && shared.integration_targets.is_empty() {
        value["releaseReminder"] = crate::release_settings::reminder(&value["identity"]);
        value["reducedMotion"] = crate::release_settings::current()["preferences"]["reducedMotion"].clone();
    }
    value["viewerVersion"] = json!(crate::release_settings::VERSION);
    value["collectionStatus"] = shared.services.collection_health()["state"].clone();
    if let Some(status) = value["identity"]["status"].as_str().map(str::to_owned) {
        value["scope"]["status"] = json!(status);
        value["scope"]["bound"] = json!(matches!(status.as_str(), "bound" | "pinned"));
    }
    if mode == Mode::Daily && shown && window.label().starts_with("panel-") {
        value["recent"] = shared.services.recent_sessions();
        value["ledger"] = shared.services.ledger_snapshot();
        value["subscription"] = crate::m3_settings::read()["subscription"].clone();
    }
    value
}

#[tauri::command]
fn gate_m3_snapshot(window: WebviewWindow, shared: State<'_, Shared>, known_details: Option<Value>) -> Value {
    let label = window.label();
    if !label.starts_with("workspace-") && !label.starts_with("companion-") { return Value::Null; }
    let alias = alias_for(label);
    let (mut value, target, generation, shown) = {
        let session = shared.session.lock().unwrap();
        let Some(slot) = session.slots.get(alias) else { return Value::Null; };
        if session.mode != Mode::Daily { return Value::Null; }
        let shown = slot.dock.is_some_and(|kind| label.starts_with(kind.label())) && visibility(surface(slot, label));
        let target = slot.host.clone().filter(|host| same_target(Some(host), slot.dock_origin.as_ref()) && slot.usable.is_some());
        let active = target.as_ref().is_some_and(|host| {
            let front = unsafe { GetForegroundWindow() } as isize;
            front == host.hwnd || front == surface(slot, label).window
        });
        let value = json!({
            "mode": if label.starts_with("companion-") { "companion" } else { "workspace" },
            "route": slot.route, "viewState": slot.view_state,
            "surfaceHandoff": slot.handoff_surface.is_some_and(|kind| label.split_once('-').is_some_and(|(surface, _)| surface == kind)),
            "hostGeneration": slot.host.as_ref().map_or(0, |host| host.window_generation),
            "expanded": !slot.dock_collapsed && !needs_companion_space(slot),
            "companionNeedsSpace": needs_companion_space(slot),
            "summaryPinned": slot.summary_pinned, "preferences": session.preferences,
            "scope": scope_view(slot,alias,target.as_ref(),&Value::Null),
            "surfaceVisible": shown, "hostTheme": target.as_ref().and_then(host::dark_theme),
        });
        (value, target.filter(|_| shown && active), slot.binding_generation, shown)
    };
    let mut identity = shared.services.snapshot(target.as_ref(), generation);
    let route = value["route"].as_str().unwrap_or("context");
    let detail = matches!(route, "context" | "workbench" | "overview" | "history" | "diagnostics" | "turns" | "turn-detail");
    let known = detail && !identity["rolloutRevision"].is_null() && known_details.as_ref().is_some_and(|known| {
        known["revision"] == identity["rolloutRevision"] && known["generation"] == identity["bindingGeneration"]
            && known["threadId"] == identity["threadId"]
    });
    let diagnostics = if detail && !known && target.is_some() {
        shared.services.workbench_snapshot(target.as_ref(), generation)["diagnostics"].clone()
    } else { Value::Null };
    // Analysis routes pull their own summaries and page data. Keep only readings
    // needed by the workbench chrome unless a route displays session cards.
    if !detail && !matches!(route, "requests" | "tokens" | "cache") {
        if let Some(fields) = identity.as_object_mut() {
            fields.remove("activity");
        }
    }
    let latest = shared.session.lock().unwrap().slots[alias].binding_generation;
    if generation == latest {
        value["identity"] = identity;
        if known { value["diagnosticsUnchanged"] = Value::Bool(true); }
        else { value["diagnostics"] = diagnostics; }
    } else {
        value["identity"] = json!({"status":"unknown","reason":"binding-generation-moved","bindingGeneration":latest});
        value["scope"]["bindingGeneration"] = json!(latest);
    }
    if let Some(status) = value["identity"]["status"].as_str().map(str::to_owned) {
        value["scope"]["status"] = json!(status);
        value["scope"]["bound"] = json!(matches!(status.as_str(), "bound" | "pinned"));
    }
    if shown {
        value["workbenchLayout"] = shared.workbench_layout.lock().unwrap().clone();
        value["analyticsSettings"] = shared.analytics_settings.lock().unwrap().clone();
        value["viewerVersion"] = json!(crate::release_settings::VERSION);
        value["collectionStatus"] = shared.services.collection_health()["state"].clone();
        if shared.integration_targets.is_empty() && !shared.services.evidence_mode() {
            value["releaseReminder"] = crate::release_settings::reminder(&value["identity"]);
            value["reducedMotion"] = crate::release_settings::current()["preferences"]["reducedMotion"].clone();
        }
    }
    value
}

fn analytics_route(route: &str) -> Option<&'static str> {
    match route {
        "analytics" | "usage" | "tokens" | "requests" | "cache" => Some("analytics"),
        "speed" => Some("speed"),
        "quota" | "models" => Some("quota"),
        "insights" => Some("insights"),
        _ => None,
    }
}

#[tauri::command]
async fn gate_m3_analytics(window: WebviewWindow, app: AppHandle, query: Value) -> Result<Value, String> {
    let route = query["route"].as_str().and_then(analytics_route).ok_or("invalid-analytics-route")?;
    if !query.is_object() || query.to_string().len() > 8192 { return Err("invalid-analytics-query".into()); }
    let label = window.label();
    if !label.starts_with("workspace-") && !label.starts_with("companion-") { return Err("analytics-view-unavailable".into()); }
    {
        let shared = app.state::<Shared>();
        let session = shared.session.lock().unwrap();
        let slot = session.slots.get(alias_for(label)).ok_or("unknown-surface")?;
        if session.mode != Mode::Daily || !slot.dock.is_some_and(|kind| label.starts_with(kind.label()))
            || !visibility(surface(slot,label)) || analytics_route(slot.route) != Some(route)
        {
            return Err("analytics-view-unavailable".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || app.state::<Shared>().services.analytics_page(route,&query))
        .await.map_err(|_| "analytics-query-unavailable".to_owned())?
}

#[tauri::command]
fn gate_m3_archive_preview(window: WebviewWindow, shared: State<'_, Shared>, thread_id: String) -> Result<Value, String> {
    let label = window.label();
    {
        let session = shared.session.lock().unwrap();
        let slot = session.slots.get(alias_for(label)).ok_or("unknown-surface")?;
        if session.mode != Mode::Daily || slot.route != "insights" || label.starts_with("panel-")
            || m3_source(slot,label).is_none()
        {
            return Err("archive-view-unavailable".into());
        }
    }
    shared.services.analytics_preview(&thread_id)
}

fn m3_source(slot: &Slot, label: &str) -> Option<Surface> {
    match label.split_once('-')?.0 {
        "panel" if slot.panel_open => Some(slot.panel),
        "workspace" if slot.dock == Some(DockKind::Workspace) => Some(slot.workspace),
        "companion" if slot.dock == Some(DockKind::Companion) => Some(slot.companion),
        _ => None,
    }.filter(|surface| visibility(*surface) && unsafe { GetForegroundWindow() } as isize == surface.window)
}

fn needs_companion_space(slot: &Slot) -> bool {
    slot.dock == Some(DockKind::Companion) && slot.usable.zip(slot.dock_work).is_some_and(|(usable, work)| {
        companion_frame(usable, work, slot.dpi, false).is_none()
    })
}

fn can_return_to(host: &HostTarget, fixtures: &[(isize,u32)]) -> bool {
    if fixtures.is_empty() { return host::matches_daily_host(host); }
    fixtures.contains(&(host.hwnd, host.pid)) && fixture::is_target(host.hwnd, host.pid)
}

async fn dispatch_ui<T: Send + 'static>(
    app: AppHandle, task: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let ui = app.clone();
    app.run_on_main_thread(move || { let _ = send.send(task(&ui)); })
        .map_err(|_| "viewer-dispatch-unavailable")?;
    tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(Duration::from_secs(10))
        .unwrap_or_else(|_| Err("viewer-dispatch-timeout".into())))
        .await.map_err(|_| "viewer-dispatch-unavailable".to_owned())?
}

fn managed_surface<'a>(session: &'a mut Session, alias: &str, kind: &str) -> Option<&'a mut Surface> {
    match kind {
        "control" => Some(&mut session.control),
        "notice" => Some(&mut session.notice),
        _ => Some(surface_mut(session.slots.get_mut(alias)?, kind)),
    }
}

fn ensure_surface(app: &AppHandle, alias: &str, kind: &str) -> Result<Surface, String> {
    let shared = app.state::<Shared>();
    let (current, mode) = {
        let mut session = shared.session.lock().unwrap();
        let mode = session.mode;
        let surface = *managed_surface(&mut session, alias, kind).ok_or("unknown-surface")?;
        (surface, mode)
    };
    if current.window != 0 {
        if webviews::retiring(current.window) { return Err("viewer-opening".into()); }
        return Ok(current);
    }
    let _building = webviews::begin(format!("{kind}-{alias}")).ok_or("viewer-opening")?;
    // The WebView2 builder pumps the Windows message queue. Do not own a slot
    // lock during creation and merge any Ready IPC received before it returns.
    let mut created = create_surface(app, &shared.webview_path, kind, alias, mode)
        .map_err(|_| "viewer-window-unavailable")?;
    let mut session = shared.session.lock().unwrap();
    let saved = managed_surface(&mut session, alias, kind).ok_or("unknown-surface")?;
    created.ready |= saved.ready;
    *saved = created;
    Ok(created)
}

fn show_decorated(surface: Surface) -> bool {
    if surface.window == 0 || webviews::retiring(surface.window) { return false; }
    let handle = hwnd(surface.window);
    webviews::set_visible(surface.window, true);
    unsafe { ShowWindow(handle, if IsIconic(handle) != 0 { SW_RESTORE } else { SW_SHOW }); }
    visibility(surface)
}

fn open_panel_action(app: &AppHandle, label: &str, route: Option<&'static str>) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let alias = alias_for(label);
    let readiness = {
        let session = shared.session.lock().unwrap();
        let slot = session.slots.get(alias).ok_or("unknown-surface")?;
        session.mode == Mode::Daily && slot.host.is_some() && slot.usable.is_some()
    };
    if readiness { ensure_surface(app, alias, "panel")?; }
    let invalidations = {
        let mut session = shared.session.lock().unwrap();
        let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
        let old_route = slot.route;
        let old_state = slot.view_state.clone();
        let old_handoff = slot.handoff_surface;
        slot.handoff_surface = None;
        if route == Some("choose-chat") {
            slot.route = "context";
            slot.view_state = json!({"clickSource":"choose-chat","openedAt":unix_millis()});
            slot.handoff_surface = Some("panel");
        } else if let Some(route) = route {
            slot.route = route;
        } else if let Some(saved) = slot.surface_states.get("panel") {
            if let Some(route) = saved.route { slot.route = route; }
            slot.view_state = saved.state.clone();
        }
        match apply_action(&mut session, label, "open-panel", None) {
            Ok(invalidations) => invalidations,
            Err(error) => {
                let slot = session.slots.get_mut(alias).unwrap();
                slot.route = old_route;
                slot.view_state = old_state;
                slot.handoff_surface = old_handoff;
                return Err(error);
            }
        }
    };
    notify_invalidations(app, invalidations);
    focus_panel(app, alias);
    Ok(())
}

fn full_update(app: &AppHandle, update: Update) {
    let shared = app.state::<Shared>();
    let daily = shared.session.lock().unwrap().mode == Mode::Daily;
    if daily {
        for view in &update.windows {
            if view.dpi == 0 || view.frame.zip(view.work).is_none_or(|(frame, work)| frame.intersect(work).is_none()) { continue; }
            let alias = &view.target.alias;
            let _ = ensure_surface(app, alias, "bar");
            let _ = ensure_surface(app, alias, "orb");
            let wake_companion = {
                let session = shared.session.lock().unwrap();
                let slot = &session.slots[alias];
                slot.companion.window == 0 && slot.dock == Some(DockKind::Companion)
                    && same_target(slot.dock_origin.as_ref(), Some(&view.target))
                    && unsafe { GetForegroundWindow() } as isize == view.target.hwnd
                    && view.frame.zip(view.work).is_some_and(|(frame, work)| {
                        frame.intersect(work).and_then(|usable| {
                            companion_layout(usable, work, view.dpi, slot.dock_collapsed)
                        }).is_some_and(|frame| !host::obscured(view.target.hwnd, &[], frame))
                    })
            };
            if wake_companion { let _ = ensure_surface(app, alias, "companion"); }
        }
    }
    let abandoned_b = daily && !update.windows.iter().any(|view| view.target.alias == "B");
    let (changed, release_b) = {
        let mut session = shared.session.lock().unwrap();
        let changed = apply_update(&mut session, update);
        let release_b = abandoned_b.then(|| {
            let slot = session.slots.get_mut("B").unwrap();
            clear_transient(slot);
            clear_dock(slot);
            slot.surface_states.clear();
            [slot.bar.window, slot.orb.window, slot.panel.window, slot.workspace.window, slot.companion.window]
        });
        (changed, release_b)
    };
    notify_invalidations(app, changed);
    if let Some(release_b) = release_b { release_b.into_iter().for_each(webviews::destroy); }
    if daily { webviews::reconcile(); }
}

fn copy_thread_link(source: isize, thread: &str) -> Result<(), String> {
    let id = crate::collectors::parse_reference(thread).filter(|id| id == thread).ok_or("unverified-thread")?;
    copy_viewer_text(source, &format!("codex://threads/{id}"))
}

fn copy_viewer_text(source: isize, text: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    let encoded = text.encode_utf16().chain([0]).collect::<Vec<_>>();
    unsafe {
        if GetForegroundWindow() as isize != source || OpenClipboard(hwnd(source)) == 0 {
            return Err("clipboard-unavailable".into());
        }
        let copied = (|| {
            let handle = GlobalAlloc(GMEM_MOVEABLE, encoded.len() * size_of::<u16>());
            if handle.is_null() { return false; }
            let data = GlobalLock(handle).cast::<u16>();
            if !data.is_null() {
                std::ptr::copy_nonoverlapping(encoded.as_ptr(), data, encoded.len());
                GlobalUnlock(handle);
                if EmptyClipboard() != 0 && !SetClipboardData(13, handle).is_null() { return true; }
            }
            GlobalFree(handle);
            false
        })();
        CloseClipboard();
        if copied { Ok(()) } else { Err("clipboard-unavailable".into()) }
    }
}

struct ReleaseContext {
    surface: Surface,
    target: Option<HostTarget>,
    generation: u64,
    webview_version: String,
    host_state: String,
}

fn release_context(shared: &Shared, label: &str, active: bool) -> Option<ReleaseContext> {
    let session = shared.session.lock().unwrap();
    if session.mode != Mode::Daily { return None; }
    let slot = session.slots.get(alias_for(label))?;
    let (surface, target) = match label.split_once('-')?.0 {
        "panel" if slot.panel_open => (slot.panel, slot.host.clone()),
        "workspace" if slot.dock == Some(DockKind::Workspace) => (slot.workspace, slot.dock_origin.clone()),
        "companion" if slot.dock == Some(DockKind::Companion) => (slot.companion, slot.dock_origin.clone()),
        _ => return None,
    };
    if !visibility(surface) || (active && unsafe { GetForegroundWindow() } as isize != surface.window) { return None; }
    Some(ReleaseContext { surface, target, generation:slot.binding_generation,
        webview_version:session.webview_version.clone(),host_state:slot.status.into() })
}

fn release_snapshot(window: &WebviewWindow, shared: &Shared, context: &ReleaseContext) -> Value {
    use crate::release_settings as release;
    let identity = shared.services.snapshot(context.target.as_ref(),context.generation);
    let valid_generation = shared.session.lock().unwrap().slots[alias_for(window.label())].binding_generation == context.generation;
    let identity = if valid_generation { identity } else { json!({"status":"unknown","reason":"binding-generation-moved"}) };
    let state = release::current();
    let version = window.app_handle().package_info().version.to_string();
    let binding = identity["status"].as_str().unwrap_or("unknown");
    let source = identity["activity"]["source"].as_str();
    let host_version = context.target.as_ref().and_then(host::package_version);
    let connection = json!({"status":binding,"binding":binding,"state":if context.target.is_some() { "connected" } else { "waiting" },
        "host":"OpenAI.Codex","hostState":context.host_state,"storeSupported":context.target.is_some(),
        "threadId":identity["threadId"], "source":source, "sampleMillis":identity["sampleMillis"],"quotaSampleMillis":identity["quota"]["sampleMillis"],
        "sampledAt":identity["usage"]["sampledAt"],
        "hostVersion":host_version,
        "version":version,"backendVersion":release::VERSION,"aligned":version == release::VERSION,"webviewVersion":context.webview_version,
        "lastError":identity["reason"],"surface":window.label().split_once('-').map(|(kind,_)|kind)});
    let statistics = shared.services.cache_status();
    let diagnostics = release::diagnostics(&connection, &statistics);
    let (model, cli) = release::config_state(&identity);
    let technical = shared.services.workbench_snapshot(context.target.as_ref(), context.generation)["diagnostics"]["technical"].clone();
    let mut quota = identity["quota"].clone();
    quota["reminder"] = if shared.integration_targets.is_empty() && !shared.services.evidence_mode() { release::reminder(&identity) } else { Value::Null };
    json!({"version":release::VERSION,"preferences":state["preferences"],"recommendedBackup":state["recommendedBackup"],
        "connection":connection,"diagnostics":{"preview":diagnostics,"statisticsBytes":statistics["bytes"]},
        "statistics":statistics,"model":model,"cli":cli,"quota":quota,"technical":technical,
        "cache":release::cache(&identity),"recovery":release::recovery(&identity),"proxy":release::proxy(),
        "subscription":crate::m3_settings::read()["subscription"],"updates":release::update_status()})
}

#[tauri::command]
fn release_state(window: WebviewWindow, shared: State<'_, Shared>) -> Result<Value,String> {
    let context = release_context(&shared,window.label(),false).ok_or("viewer-not-visible")?;
    Ok(release_snapshot(&window,&shared,&context))
}

#[tauri::command]
async fn release_action(window: WebviewWindow, shared: State<'_,Shared>, action: String, payload: Option<Value>) -> Result<Value,String> {
    use crate::release_settings as release;
    let context = release_context(&shared,window.label(),true).ok_or("viewer-not-active")?;
    if !shared.integration_targets.is_empty() || shared.services.evidence_mode() { return Err("fixture-release-action-disabled".into()); }
    let payload = payload.as_ref().unwrap_or(&Value::Null);
    match action.as_str() {
        "save-preferences" | "apply-recommended" | "restore-recommended" => release::update(&action,payload),
        "apply-cli-window" | "restore-cli-window" => release::cli(&action,payload),
        "launch-isolated-cli" => {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB,CREATE_NEW_CONSOLE};
            let home = release::cli_profile()?;
            let executable = context.target.as_ref().and_then(host::cli_for).ok_or("cli-not-installed")?;
            let temp = crate::daily::cli_temp().map_err(|_| "cli-start-failed")?;
            std::process::Command::new(executable).current_dir(&home).args(["--sandbox","read-only"])
                .env("CODEX_HOME",&home).env("TEMP",&temp).env("TMP",&temp)
                .env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY").env_remove("WEBVIEW2_USER_DATA_FOLDER")
                .creation_flags(CREATE_NEW_CONSOLE | CREATE_BREAKAWAY_FROM_JOB).spawn().map_err(|_| "cli-start-failed")?;
            Ok(json!({"ok":true}))
        }
        "copy-diagnostics" | "export-diagnostics" => {
            let snapshot = release_snapshot(&window,&shared,&context);
            let report = &snapshot["diagnostics"]["preview"];
            if action == "export-diagnostics" { return release::export(report); }
            let text = serde_json::to_string_pretty(report).map_err(|_| "diagnostics-invalid")?;
            copy_viewer_text(context.surface.window,&text)?;
            Ok(json!({"ok":true}))
        }
        "clear-statistics" => {
            let result = shared.services.clear_statistics();
            shared.services.refresh();
            Ok(result)
        }
        "open-diagnostics-folder" => { release::open_diagnostics_folder()?; Ok(json!({"ok":true})) }
        "save-subscription" => {
            let subscription = payload.get("subscription").ok_or("invalid-analytics-settings")?;
            let saved = crate::m3_settings::write(&json!({"subscription":subscription}))?;
            *shared.analytics_settings.lock().unwrap() = saved.clone();
            Ok(saved)
        }
        "open-official" => { release::open_official(payload["target"].as_str().ok_or("unknown-official-entry")?)?; Ok(json!({"ok":true})) }
        "probe-proxy" => tauri::async_runtime::spawn_blocking(release::probe_proxy).await.map_err(|_| "proxy-probe-failed".to_owned()),
        "check-updates" => Ok(release::update_status()),
        _ => Err("unknown-release-action".into()),
    }
}

#[tauri::command]
async fn gate_m3_action(window: WebviewWindow, app: AppHandle, action: String, route: Option<String>, state: Option<Value>, resume: Option<bool>) -> Result<Value, String> {
    let label = window.label();
    let alias = alias_for(label);
    let shared = app.state::<Shared>();
    let (origin, host, generation) = {
        let session = shared.session.lock().unwrap();
        if session.mode != Mode::Daily { return Err("daily-mode-required".into()); }
        let slot = session.slots.get(alias).ok_or("unknown-surface")?;
        let origin = m3_source(slot, label).ok_or("viewer-not-active")?;
        if action == "pin-archive" && (slot.route != "insights" || label.starts_with("panel-")) { return Err("archive-view-unavailable".into()); }
        let host = if label.starts_with("panel-") { slot.host.clone() } else { slot.dock_origin.clone() };
        (origin, host, slot.binding_generation)
    };
    if action == "open-browser" {
        if !shared.integration_targets.is_empty() { return Err("fixture-external-open-disabled".into()); }
        crate::m3_cli::open_local_dashboard()?;
        return Ok(json!({"ok":true}));
    }
    if action == "refresh" {
        shared.services.refresh();
        return Ok(json!({"ok":true}));
    }
    if action == "resume-collection" {
        shared.services.resume()?;
        return Ok(json!({"ok":true}));
    }
    if action == "save-layout" {
        if !shared.integration_targets.is_empty() { return Err("fixture-layout-write-disabled".into()); }
        let mut layout = shared.workbench_layout.lock().unwrap();
        let next = crate::workbench_store::save_layout(state.as_ref().ok_or("layout-required")?)?;
        *layout = next.clone();
        return Ok(json!({"layout":next}));
    }
    if action == "analytics-settings" {
        if !shared.integration_targets.is_empty() { return Err("fixture-settings-write-disabled".into()); }
        let mut settings = shared.analytics_settings.lock().unwrap();
        let saved = crate::m3_settings::write(state.as_ref().ok_or("settings-required")?)?;
        *settings = saved.clone();
        return Ok(saved);
    }
    if action == "export-speed" {
        if !shared.integration_targets.is_empty() { return Err("fixture-export-disabled".into()); }
        let csv = state.as_ref().and_then(|state| state["csv"].as_str()).ok_or("speed-export-required")?;
        return crate::m3_settings::export(csv);
    }
    if action == "copy-link" {
        let id = shared.services.bound_thread(host.as_ref(), generation).ok_or("unverified-thread")?;
        if !shared.integration_targets.is_empty() { return Err("fixture-clipboard-write-disabled".into()); }
        copy_thread_link(origin.window, &id)?;
        return Ok(json!({"ok":true}));
    }
    let selected = match action.as_str() {
        "workspace" => Some(DockKind::Workspace),
        "companion" => Some(DockKind::Companion),
        _ => None,
    };
    if selected == Some(DockKind::Companion) {
        let session = shared.session.lock().unwrap();
        let slot = &session.slots[alias];
        if slot.usable.zip(slot.dock_work).and_then(|(usable, work)| companion_frame(usable, work, slot.dpi, false)).is_none() {
            return Err("companion-space-unavailable".into());
        }
    }
    let route = route.as_deref().map(|route| dock_route(route).ok_or("unknown-route")).transpose()?;
    let state = if action == "pin-archive" { state } else { state.map(bounded_view_state).transpose()? };
    let return_host = host.filter(|host| can_return_to(host, &shared.integration_targets));
    let source_label = label.to_owned();
    dispatch_ui(app, move |ui| {
        let alias = alias_for(&source_label);
        if let Some(kind) = selected { ensure_surface(ui, alias, kind.label())?; }
        if action == "compact" { ensure_surface(ui, alias, "panel")?; }
        apply_m3_transition(ui, &source_label, &action, route, state, return_host,
            origin, selected, resume.unwrap_or(false))
    }).await
}

fn apply_m3_transition(app: &AppHandle, label: &str, action: &str, mut route: Option<&'static str>, mut state: Option<Value>,
    return_host: Option<HostTarget>, origin: Surface, selected: Option<DockKind>, resume: bool) -> Result<Value,String>
{
    let shared = app.state::<Shared>();
    let alias = alias_for(label);
    let mut target_label = None;
    let invalidations = {
        let mut session = shared.session.lock().unwrap();
        let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
        if m3_source(slot, label).map(|surface| surface.window) != Some(origin.window) { return Err("viewer-not-active".into()); }
        if action == "pin-archive" {
            if return_host.is_none() || !same_target(return_host.as_ref(), slot.host.as_ref()) { return Err("source-window-unavailable".into()); }
            let id = state.as_ref().and_then(|state| state["threadId"].as_str()).ok_or("unverified-thread")?;
            shared.services.pin_workbench_thread(slot.host.as_ref(), id)?;
            if let Some(route) = route { slot.route = route; }
            slot.binding_generation += 1;
            vec![(alias.to_owned(), slot.binding_generation)]
        } else {
            match action {
                "workspace" | "companion" => {
                    let kind = selected.unwrap();
                    let target = return_host.filter(|host| same_target(Some(host), slot.host.as_ref())).ok_or("source-window-unavailable")?;
                    let usable = slot.usable.ok_or("source-window-unavailable")?;
                    if resume {
                        if let Some(saved) = slot.surface_states.get(kind.label()) {
                            route = saved.route.or(route);
                            state = Some(saved.state.clone());
                        }
                    }
                    let target_window = *dock_surface(slot, kind);
                    let opened = if kind == DockKind::Workspace {
                        show_decorated(target_window)
                    } else {
                        let frame = companion_frame(usable, slot.dock_work.unwrap_or(usable), slot.dpi, false).ok_or("companion-space-unavailable")?;
                        show_at(dock_surface(slot, kind), frame, Shape::Plain, true)
                    };
                    if !opened { return Err("viewer-window-unavailable".into()); }
                    let former = if kind == DockKind::Workspace { slot.companion } else { slot.workspace };
                    hide(former);
                    clear_transient(slot);
                    slot.dock = Some(kind);
                    slot.dock_origin = Some(target);
                    slot.dock_collapsed = false;
                    unsafe { SetForegroundWindow(hwnd(target_window.window)) };
                    target_label = Some(kind.label());
                }
                "compact" => {
                    let host = return_host.filter(|host| same_target(Some(host), slot.host.as_ref())).ok_or("source-window-unavailable")?;
                    let usable = slot.usable.ok_or("source-window-unavailable")?;
                    let frame = panel_frame(usable, slot.dpi, true, is_menu(compact_route(route.unwrap_or(slot.route))));
                    if !show_at(&mut slot.panel, frame, Shape::Plain, true) { return Err("viewer-window-unavailable".into()); }
                    clear_dock(slot);
                    slot.panel_open = true;
                    slot.panel_returns_to_host = host::visible_frame(host.hwnd).is_some();
                    unsafe { SetForegroundWindow(hwnd(slot.panel.window)) };
                    target_label = Some("panel");
                }
                "return-host" => {
                    let host = return_host.ok_or("source-window-unavailable")?;
                    unsafe {
                        let handle = hwnd(host.hwnd);
                        if IsIconic(handle) != 0 { ShowWindow(handle, SW_RESTORE); }
                        if SetForegroundWindow(handle) == 0 && GetForegroundWindow() != handle { return Err("host-focus-unavailable".into()); }
                    }
                    if label.starts_with("panel-") { clear_transient(slot); }
                    slot.focus_returns += 1;
                }
                "close-companion" if slot.dock == Some(DockKind::Companion) => {
                    clear_dock(slot);
                    if let Some(host) = return_host.filter(|host| host::visible_frame(host.hwnd).is_some()) {
                        unsafe { SetForegroundWindow(hwnd(host.hwnd)); }
                    }
                }
                "collapse" | "expand" if slot.dock.is_some() => {
                    let collapsed = action == "collapse";
                    if !collapsed && slot.dock == Some(DockKind::Companion)
                        && slot.usable.zip(slot.dock_work).and_then(|(usable, work)| companion_frame(usable, work, slot.dpi, false)).is_none() {
                        return Err("companion-space-unavailable".into());
                    }
                    slot.dock_collapsed = collapsed;
                }
                "toggle-summary" => { slot.summary_pinned = !slot.summary_pinned; }
                "navigate" | "save-state" => {}
                _ => return Err("unknown-viewer-action".into()),
            }
            if let Some(kind) = target_label {
                slot.handoff_surface = (!resume && state.is_some()).then_some(kind);
            }
            if let Some(route) = route { slot.route = route; }
            if let Some(state) = state { slot.view_state = state; }
            let update = session.last.clone();
            apply_update(&mut session, update)
        }
    };
    notify_invalidations(app, invalidations);
    if let Some(kind) = target_label {
        if kind == "panel" { focus_panel(app, alias); }
        else if let Some(viewer) = app.get_webview_window(&format!("{kind}-{alias}")) {
            let _ = viewer.set_focus();
            let _ = viewer.as_ref().set_focus();
            let _ = viewer.eval("window.dispatchEvent(new Event('ccv-m3-opened'));");
        }
    }
    Ok(json!({"ok":true}))
}

enum PinChange<'a> { Link(&'a str), Recent(&'a str), Clear }

fn change_pin(window: &WebviewWindow, app: &AppHandle, shared: &Shared, change: PinChange<'_>) -> Result<(), String> {
    let alias = alias_for(window.label());
    let generation = {
        let mut session = shared.session.lock().unwrap();
        if !session.mode.supplies_identity() { return Err("fixture-has-no-live-identity".into()); }
        let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
        let foreground = unsafe { GetForegroundWindow() } as isize;
        let active_panel = window.label().starts_with("panel-") && slot.panel_open && visibility(slot.panel) && foreground == slot.panel.window;
        let clicked_rail = matches!(change, PinChange::Clear) && window.label().starts_with("bar-")
            && slot.host.as_ref().is_some_and(|host| host.hwnd == foreground || slot.bar.window == foreground)
            && hit_visible_surface(slot.bar);
        if !active_panel && !clicked_rail { return Err("viewer-not-active".into()); }
        let cause = match change {
            PinChange::Link(link) => { shared.services.pin(slot.host.as_ref(), link)?; "manual-pin" }
            PinChange::Recent(id) => { shared.services.pin_recent(slot.host.as_ref(), id)?; "manual-pin" }
            PinChange::Clear => { shared.services.unpin(slot.host.as_ref())?; "manual-unpin" }
        };
        slot.binding_generation += 1;
        let generation = slot.binding_generation;
        let began = session.began;
        record_invalidation(&mut session.metrics, alias, generation, cause, began);
        generation
    };
    notify_invalidations(app, vec![(alias.to_owned(), generation)]);
    Ok(())
}

#[tauri::command]
fn gate_pin(window: WebviewWindow, app: AppHandle, shared: State<'_, Shared>, link: String) -> Result<(), String> {
    change_pin(&window, &app, &shared, PinChange::Link(&link))
}

#[tauri::command]
fn gate_unpin(window: WebviewWindow, app: AppHandle, shared: State<'_, Shared>) -> Result<(), String> {
    change_pin(&window, &app, &shared, PinChange::Clear)
}

#[tauri::command]
fn gate_pin_recent(window: WebviewWindow, app: AppHandle, shared: State<'_, Shared>, id: String) -> Result<(), String> {
    change_pin(&window, &app, &shared, PinChange::Recent(&id))
}

#[tauri::command]
fn gate_search_sessions(window: WebviewWindow, shared: State<'_, Shared>, query: String, offset: usize) -> Result<Value, String> {
    {
        let session = shared.session.lock().unwrap();
        let slot = session.slots.get(alias_for(window.label())).ok_or("unknown-surface")?;
        if session.mode != Mode::Daily || !window.label().starts_with("panel-") || !slot.panel_open
            || !visibility(slot.panel) || unsafe { GetForegroundWindow() } as isize != slot.panel.window {
            return Err("viewer-not-active".into());
        }
    }
    if query.chars().count() > 200 || offset > 100_000 { return Err("invalid-search".into()); }
    Ok(shared.services.search_sessions(&query, offset))
}

#[tauri::command]
fn gate_quick_match(window: WebviewWindow, app: AppHandle, shared: State<'_, Shared>, expected_generation: u64) -> Result<u64, String> {
    let label = window.label();
    let alias = alias_for(label);
    let generation = {
        let mut session = shared.session.lock().unwrap();
        if session.mode != Mode::Daily { return Err("daily-mode-required".into()); }
        let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
        let host = slot.host.as_ref().filter(|_| slot.usable.is_some()).ok_or("no-confirmed-codex-window")?;
        let foreground = unsafe { GetForegroundWindow() } as isize;
        let active = (label.starts_with("bar-") && visibility(slot.bar) && (foreground == host.hwnd || foreground == slot.bar.window))
            || (label.starts_with("panel-") && slot.panel_open && visibility(slot.panel) && foreground == slot.panel.window);
        if !active { return Err("viewer-not-active".into()); }
        if slot.binding_generation != expected_generation { return Err("window-scope-changed".into()); }
        let generation = shared.services.quick_match(host, expected_generation)?;
        if generation == expected_generation { return Ok(generation); }
        slot.binding_generation = generation;
        let began = session.began;
        record_invalidation(&mut session.metrics, alias, generation, "quick-match", began);
        generation
    };
    notify_invalidations(&app, vec![(alias.to_owned(), generation)]);
    Ok(generation)
}

#[tauri::command]
fn gate_refresh(shared: State<'_, Shared>) { shared.services.refresh(); }

#[tauri::command]
fn gate_rendered(window: WebviewWindow, shared: State<'_, Shared>, status: String,
    binding_generation: u64, evidence_alias: Option<String>, reason: Option<String>, has_usage: bool,
    assistant_completed_at: Option<String>, assistant_line_observed_unix_ms: Option<u64>,
    assistant_completion_count: Option<u64>, live_check_reply: Option<bool>, usage_sampled_at: Option<String>,
    visible_context_tokens: Option<u64>, visible_context_window: Option<u64>, heartbeat: Option<bool>) {
    let mut session = shared.session.lock().unwrap();
    if !matches!(status.as_str(), "unknown" | "bound" | "pinned") {
        return;
    }
    let window_alias = alias_for(window.label());
    let visible = session.slots.get(window_alias)
        .is_some_and(|slot| visibility(surface(slot, window.label())));
    let evidence_mode = shared.services.evidence_mode();
    // The desktop oracle uses visible changes only. Hidden WebViews can still
    // poll, but cannot consume the long-run evidence buffer.
    if evidence_mode && !visible { return; }
    let limit = if evidence_mode { 30000 } else { 3000 };
    if session.metrics.rendered.len() >= limit {
        session.metrics.render_events_dropped += 1;
        return;
    }
    let alias = evidence_alias.filter(|value| matches!(value.as_str(), "A" | "B"));
    let reason = reason.filter(|value| status == "unknown" && !value.is_empty() && value.len() <= 64
        && value.bytes().all(|byte| byte == b'-' || byte.is_ascii_lowercase()));
    let at_ms = elapsed(session.began);
    let gate_value = alias.is_some() && status != "unknown" && evidence_mode;
    let usage_sampled_at = usage_sampled_at.filter(|value| crate::collectors::valid_timestamp(value));
    session.metrics.rendered.push(json!({
        "windowAlias": window_alias, "surface": window.label().split('-').next(), "visible": visible,
        "status": status, "bindingGeneration": binding_generation, "evidenceAlias": alias,
        "reason": reason, "hasUsage": has_usage, "atMs": at_ms, "atUnixMs": unix_millis(),
        "assistantCompletedAt": gate_value.then_some(assistant_completed_at).flatten(),
        "assistantLineObservedUnixMs": gate_value.then_some(assistant_line_observed_unix_ms).flatten(),
        "assistantCompletionCount": gate_value.then_some(assistant_completion_count).flatten(),
        "liveCheckReply": gate_value && live_check_reply.unwrap_or(false),
        "usageSampledAt": gate_value.then_some(usage_sampled_at).flatten(),
        "visibleContextTokens": (gate_value && has_usage).then_some(visible_context_tokens).flatten(),
        "visibleContextWindow": (gate_value && has_usage).then_some(visible_context_window).flatten(),
        "heartbeat": heartbeat.unwrap_or(false),
    }));
}

fn pointer() -> Option<POINT> {
    let mut point: POINT = unsafe { zeroed() };
    (unsafe { GetCursorPos(&mut point) } != 0).then_some(point)
}

fn drag_origin(slot: &Slot, coordinates: Option<(f64, f64)>) -> Option<POINT> {
    let frame = slot.orb.frame;
    let half_width = f64::from(frame.width()) * 48.0 / f64::from(slot.dpi.max(1));
    if let Some((x, y)) = coordinates.filter(|(x, y)| (-14.0..=14.0).contains(&(x-half_width))
        && (-22.0..=-3.0).contains(&(y-half_width))) {
        let scale = f64::from(slot.dpi) / 96.0;
        Some(POINT { x: frame.left + (x * scale).round() as i32, y: frame.top + (y * scale).round() as i32 })
    } else {
        None
    }
}

fn track_native_orb(slot: &mut Slot, point: POINT, foreground: isize) -> bool {
    let Some(host) = slot.host.as_ref() else { return false; };
    if foreground != host.hwnd && foreground != slot.orb.window || !visibility(slot.orb) { return false; }
    let Some(drag) = slot.native_drag.as_mut() else { return false; };
    let dx = point.x - drag.started.x;
    let dy = point.y - drag.started.y;
    let Some(usable) = slot.usable else { return false; };
    let destination = orb_landing(drag, point, usable);
    if !drag.moved {
        let gap = i64::from(dip(5, slot.dpi));
        if i64::from(dx).pow(2) + i64::from(dy).pow(2) <= gap.pow(2) { return false; }
        drag.moved = true;
        if slot.expanded {
            slot.set_orb_expanded(false);
            let frame = slot.orb.frame;
            // Collapse the hit region once at drag start, never on a movement tick.
            let shape = Shape::Orb(slot.dpi, false, true);
            slot.orb.region_applied = ensure_shape(&mut slot.orb, shape, frame.width(), frame.height());
            if slot.orb.region_applied { slot.orb.shape = shape; }
        }
    }
    move_surface(&mut slot.orb, destination)
}

fn finish_native_orb(slot: &mut Slot, point: POINT, foreground: isize, preferences: &mut Preferences) -> Result<bool, String> {
    track_native_orb(slot, point, foreground);
    if !slot.native_drag.take().is_some_and(|drag| drag.moved) { return Ok(false); }
    orb_keyboard(slot.orb, false);
    if foreground != slot.orb.window && !slot.host.as_ref().is_some_and(|host| foreground == host.hwnd) {
        return Ok(false);
    }
    if foreground == slot.orb.window { return_from_orb(slot); }
    if let Some(usable) = slot.usable {
        let mut updated = preferences.clone();
        updated.orb_position = None;
        updated.orb_position_ratio = Some(orb_ratio(orb_anchor_frame(slot.orb.frame, slot.dpi), usable));
        updated.save(&preferences_path()).map_err(|_| "settings-save-failed")?;
        *preferences = updated;
    }
    Ok(true)
}

fn orb_landing(drag: &NativeDrag, point: POINT, usable: Frame) -> Frame {
    let width = drag.initial.width();
    let height = drag.initial.height();
    pane_frame((drag.initial.left + point.x - drag.started.x).clamp(usable.left, (usable.right - width).max(usable.left)),
        (drag.initial.top + point.y - drag.started.y).clamp(usable.top, (usable.bottom - height).max(usable.top)), width, height)
}

fn return_from_orb(slot: &mut Slot) {
    if let Some(host) = slot.host.as_ref().filter(|host| slot.orb_returns_to_host && host::visible_frame(host.hwnd).is_some()) {
        unsafe { SetForegroundWindow(hwnd(host.hwnd)) };
    } else {
        hide(slot.orb);
    }
    slot.orb_returns_to_host = false;
}

fn hit_visible_surface(surface: Surface) -> bool {
    visibility(surface) && pointer().is_some_and(|point| unsafe {
        GetAncestor(WindowFromPoint(point), GA_ROOT) as isize == surface.window
    })
}

fn apply_action(session: &mut Session, label: &str, action: &str, coordinates: Option<(f64,f64)>) -> Result<Vec<(String, u64)>, String> {
    let alias = alias_for(label);
    let daily = session.mode == Mode::Daily;
    let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
    match action {
        "ready" => { surface_mut(slot, label).ready = true; }
        "toggle-orb" if label.starts_with("orb-") => {
            slot.set_orb_expanded(!slot.expanded);
            if daily && slot.expanded && slot.panel_open && is_menu(slot.route) {
                slot.panel_open = false;
                hide(slot.panel);
            }
            if daily && slot.dragging.is_none() {
                orb_keyboard(slot.orb, slot.expanded);
                if slot.expanded && visibility(slot.orb) {
                    let foreground = unsafe { GetForegroundWindow() } as isize;
                    slot.orb_returns_to_host = slot.host.as_ref().is_some_and(|host| host.hwnd == foreground);
                    unsafe { SetForegroundWindow(hwnd(slot.orb.window)) };
                } else if unsafe { GetForegroundWindow() } as isize == slot.orb.window {
                    return_from_orb(slot);
                }
            }
        }
        "drag-start" if daily && label.starts_with("orb-") => {
            if visibility(slot.orb) && slot.native_drag.is_none() {
                if let Some(started) = drag_origin(slot, coordinates) {
                    slot.native_drag = Some(NativeDrag { began: Instant::now(), started, initial: slot.orb.frame, moved: false });
                    session.orb_tracking.store(true, Ordering::Relaxed);
                }
            }
            return Ok(vec![]);
        }
        "drag-start" if label.starts_with("orb-") => {
            if let Some(point) = pointer() { slot.dragging = Some((point, slot.orb.frame)); }
        }
        "drag-move" if !daily && label.starts_with("orb-") => {
            if let (Some((start, initial)), Some(usable), Some(point)) = (slot.dragging, slot.usable, pointer()) {
                let to_dip = |px: i32| (i64::from(px) * 96 / i64::from(slot.dpi.max(1))) as i32;
                slot.dragged = Some((
                    to_dip(initial.left + point.x - start.x - usable.left).clamp(0, (logical_width(usable, slot.dpi) - ORB_EDGE).max(0)),
                    to_dip(initial.top + point.y - start.y - usable.top).clamp(0, (to_dip(usable.height()) - ORB_EDGE).max(0)),
                ));
            }
        }
        "drag-end" if daily && label.starts_with("orb-") => {
            let foreground = unsafe { GetForegroundWindow() } as isize;
            let changed = match pointer() {
                Some(point) => finish_native_orb(slot, point, foreground, &mut session.preferences),
                None => { slot.native_drag = None; Ok(false) }
            };
            session.orb_tracking.store(false, Ordering::Relaxed);
            if !changed? { return Ok(vec![]); }
        }
        "drag-end" if label.starts_with("orb-") => { slot.dragging = None; }
        "orb-hide" | "orb-show" if daily => {
            session.preferences.orb_visible = action == "orb-show";
            session.preferences.save(&preferences_path()).map_err(|_| "settings-save-failed")?;
            slot.set_orb_expanded(false);
        }
        "open-panel" if slot.host.is_some() && slot.usable.is_some() => {
            let foreground = unsafe { GetForegroundWindow() } as isize;
            let host = slot.host.as_ref().unwrap().hwnd;
            let clicked_passive = daily && (label.starts_with("bar-") || label.starts_with("orb-"))
                && slot.status == "passive-visible" && hit_visible_surface(surface(slot, label));
            let origin = surface(slot, label);
            let focused_rail = daily && label.starts_with("bar-") && foreground == origin.window && visibility(origin);
            if foreground != host && foreground != slot.panel.window && !(daily && foreground == slot.orb.window) && !focused_rail && !clicked_passive {
                return Err("host-no-longer-active".into());
            }
            if foreground != slot.panel.window {
                slot.panel_returns_to_host = !daily || foreground == host
                    || (foreground == slot.orb.window && slot.orb_returns_to_host);
            }
            slot.panel_focus_ready = false;
            if !show_at(&mut slot.panel, panel_frame(slot.usable.unwrap(), slot.dpi, daily, is_menu(slot.route)), Shape::Plain, true) {
                return Err("viewer-window-unavailable".into());
            }
            slot.panel_open = true;
            if daily {
                slot.set_orb_expanded(false);
                orb_keyboard(slot.orb, false);
            }
            unsafe { SetForegroundWindow(hwnd(slot.panel.window)) };
        }
        "panel-focused" if label.starts_with("panel-") && slot.panel_open => {
            slot.panel_focus_ready = true;
            return Ok(vec![]);
        }
        "close-panel" if label.starts_with("panel-") => {
            let was_ours = unsafe { GetForegroundWindow() } as isize == slot.panel.window;
            let return_host = !daily || slot.panel_returns_to_host;
            slot.panel_open = false;
            slot.panel_focus_ready = false;
            slot.panel_returns_to_host = false;
            hide(slot.panel);
            if let Some(host) = slot.host.as_ref().filter(|host| return_host && was_ours && host::visible_frame(host.hwnd).is_some()) {
                unsafe { SetForegroundWindow(hwnd(host.hwnd)) };
                if unsafe { GetForegroundWindow() } as isize == host.hwnd { slot.focus_returns += 1; }
            }
        }
        _ => return Err("unsupported-surface-action".into()),
    }
    let update = session.last.clone();
    Ok(apply_update(session, update))
}

#[tauri::command]
fn gate_orb_label(window: WebviewWindow, shared: State<'_,Shared>, bounds: Option<[i32;4]>) -> Result<(),String> {
    let mut session = shared.session.lock().unwrap();
    let alias = window.label().strip_prefix("orb-").ok_or("unknown-surface")?;
    let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
    if !window.hwnd().is_ok_and(|h| h.0 as isize == slot.orb.window) { return Err("unknown-surface".into()); }
    let label = match bounds {
        Some([left,top,right,bottom]) if slot.expanded => {
            if left < 0 || top < 0 || right > ORB_LABEL_SPACE || bottom > ORB_LABEL_SPACE ||
                left >= right || top >= bottom || right-left > 132 || bottom-top > 24 {
                return Err("invalid-label-bounds".into());
            }
            Some(Frame {left,top,right,bottom})
        }
        _ => None,
    };
    let orb = &mut slot.orb;
    if orb.orb_label != label {
        orb.orb_label = label;
        if matches!(orb.shape, Shape::Orb(_,true,true)) {
            orb.region_applied = ensure_shape(orb,orb.shape,orb.frame.width(),orb.frame.height());
        }
    }
    Ok(())
}

#[tauri::command]
async fn gate_action(window: WebviewWindow, app: AppHandle, action: String,
    x: Option<f64>, y: Option<f64>) -> Result<(), String> {
    dispatch_ui(app, move |ui| apply_surface_action(ui, window, &action, x.zip(y))).await
}

fn apply_surface_action(app: &AppHandle, window: WebviewWindow, action: &str,
    coordinates: Option<(f64,f64)>) -> Result<(), String> {
    if action == "exit" { app.exit(0); return Ok(()); }
    if action == "close-panel" && window.label() == "panel-standalone" { app.exit(0); return Ok(()); }
    if action == "open-panel" { return open_panel_action(app, window.label(), None); }
    let shared = app.state::<Shared>();
    if action == "resume-collection" {
        let session = shared.session.lock().unwrap();
        if session.mode != Mode::Daily || !window.label().starts_with("panel-") || session.slots.get(alias_for(window.label()))
            .and_then(|slot| m3_source(slot, window.label())).is_none() {
            return Err("viewer-not-active".into());
        }
        drop(session);
        return shared.services.resume();
    }
    let (invalidations, notice) = {
        let mut session = shared.session.lock().unwrap();
        let notice = (action == "orb-hide").then(|| {
            let slot = session.slots.get(alias_for(window.label()))?;
            let access = match window.label().split_once('-')?.0 {
                "panel" => slot.route == "orb-menu" && m3_source(slot, window.label()).is_some(),
                "orb" => hit_visible_surface(slot.orb) || unsafe { GetForegroundWindow() } as isize == slot.orb.window,
                _ => false,
            };
            (access && slot.orb.window != 0)
                .then(|| (slot.orb.frame, slot.dpi, slot.dock_work.unwrap_or(slot.usable.unwrap_or(slot.orb.frame))))
        }).flatten();
        if action == "orb-hide" && notice.is_none() { return Err("viewer-not-active".into()); }
        let invalidations = apply_action(&mut session, window.label(), action, coordinates)?;
        if action == "orb-show" { hide_orb_notice(&mut session); }
        (invalidations, notice)
    };
    notify_invalidations(app, invalidations);
    if let Some((orb, dpi, work)) = notice { show_orb_notice(app, orb, dpi, work); }
    if action == "toggle-orb" && window.hwnd().is_ok_and(|native| unsafe { GetForegroundWindow() } as isize == native.0 as isize) {
        let _ = window.as_ref().set_focus();
    }
    if action == "ready" && !shared.ready_path.is_file() {
        let _ = std::fs::write(&shared.ready_path, b"ready");
    }
    Ok(())
}

fn focus_panel(app: &AppHandle, alias: &str) {
    if let Some(panel) = app.get_webview_window(&format!("panel-{alias}")) {
        let _ = panel.set_focus();
        let _ = panel.as_ref().set_focus();
        let _ = panel.eval("window.dispatchEvent(new Event('ccv-panel-opened'));");
    }
}

#[tauri::command]
async fn gate_navigate(window: WebviewWindow, app: AppHandle, route: String) -> Result<(), String> {
    let route = ["context", "quota", "tokens", "speed", "models", "requests", "cli", "settings", "more", "orb-menu", "history", "cache", "choose-chat"]
        .into_iter().find(|&allowed| allowed == route).ok_or("unknown-route")?;
    dispatch_ui(app, move |ui| {
        if ui.state::<Shared>().session.lock().unwrap().mode != Mode::Daily {
            return Err("daily-mode-required".into());
        }
        open_panel_action(ui, window.label(), Some(route))
    }).await
}

#[tauri::command]
fn gate_preferences(app: AppHandle, shared: State<'_, Shared>, patch: Value) -> Result<Preferences, String> {
    let (preferences, invalidations) = {
        let mut session = shared.session.lock().unwrap();
        if session.mode != Mode::Daily { return Err("daily-mode-required".into()); }
        let next = session.preferences.merged(patch)?;
        next.save(&preferences_path()).map_err(|_| "settings-save-failed")?;
        session.preferences = next.clone();
        if !next.orb_visible { for slot in session.slots.values_mut() { slot.set_orb_expanded(false); } }
        if next.orb_visible { hide_orb_notice(&mut session); }
        let update = session.last.clone();
        (next, apply_update(&mut session, update))
    };
    notify_invalidations(&app, invalidations);
    Ok(preferences)
}

fn show_control(app: &AppHandle) {
    let Ok(control) = ensure_surface(app, "A", "control") else { return; };
    if show_decorated(control) {
        let Some(window) = app.get_webview_window("control-A") else { return; };
        let _ = window.set_focus();
        let _ = window.as_ref().set_focus();
        let _ = window.eval("window.dispatchEvent(new Event('ccv-control-opened'));");
    }
}

fn hide_orb_notice(session: &mut Session) {
    session.notice_since = None;
    hide(session.notice);
}

fn show_orb_notice(app: &AppHandle, orb: Frame, dpi: u32, work: Frame) {
    if work.width() <= 0 || work.height() <= 0 { return; }
    if ensure_surface(app, "A", "notice").is_err() { return; }
    let shared = app.state::<Shared>();
    let width = work.width().min(dip(270,dpi));
    let height = work.height().min(dip(76,dpi));
    let left = (orb.left + (orb.width() - width) / 2).clamp(work.left, work.right - width);
    let top = (orb.top - height - dip(4,dpi)).clamp(work.top, work.bottom - height);
    let now = Instant::now();
    {
        let mut session = shared.session.lock().unwrap();
        if session.preferences.orb_visible { return; }
        if !show_at(&mut session.notice, Frame { left, top, right: left + width, bottom: top + height }, Shape::Plain, false) { return; }
        session.notice_since = Some(now);
    }
    if let Some(window) = app.get_webview_window("notice-A") {
        let _ = window.eval("window.dispatchEvent(new Event('ccv-control-opened'));");
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(6));
        let ui = app.clone();
        let _ = app.run_on_main_thread(move || {
            let shared = ui.state::<Shared>();
            let mut session = shared.session.lock().unwrap();
            if session.notice_since == Some(now) { hide_orb_notice(&mut session); }
        });
    });
}

#[tauri::command]
fn gate_control_snapshot(window: WebviewWindow, shared: State<'_, Shared>) -> Value {
    if !matches!(window.label(), "control-A" | "notice-A") { return Value::Null; }
    let session = shared.session.lock().unwrap();
    let host_available = session.slots.values().any(|slot| slot.usable.is_some());
    let health = shared.services.collection_health();
    let state = match health["state"].as_str() {
        Some("paused") => "paused",
        _ if host_available => "following",
        _ => "waiting",
    };
    json!({
        "state": state, "hostAvailable": host_available, "collectionStatus": health["state"],
        "preferences": session.preferences, "viewerVersion": crate::release_settings::VERSION,
        "notice": (window.label() == "notice-A" && session.notice_since.is_some()).then_some("orb-hidden"),
    })
}

fn control_source(session: &Session, label: &str) -> Option<Surface> {
    let foreground = unsafe { GetForegroundWindow() } as isize;
    match label {
        "control-A" if visibility(session.control) && foreground == session.control.window => Some(session.control),
        "notice-A" if session.notice_since.is_some() && hit_visible_surface(session.notice) => Some(session.notice),
        _ => None,
    }
}

#[tauri::command]
async fn gate_control_action(window: WebviewWindow, app: AppHandle, action: String) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let label = window.label();
    {
        let session = shared.session.lock().unwrap();
        if control_source(&session, label).is_none() { return Err("viewer-not-active".into()); }
    }
    if label == "notice-A" && !matches!(action.as_str(), "restore-orb" | "close") { return Err("unknown-viewer-action".into()); }
    match action.as_str() {
        "resume" => shared.services.resume(),
        "restore-orb" => dispatch_ui(app, |ui| gate_preferences(ui.clone(), ui.state(), json!({"orbVisible":true})).map(|_| ())).await,
        "restore-bar" => dispatch_ui(app, |ui| gate_preferences(ui.clone(), ui.state(), json!({"barMode":"complete"})).map(|_| ())).await,
        "close" => {
            let notice = label == "notice-A";
            dispatch_ui(app, move |ui| {
                let state = ui.state::<Shared>();
                let mut session = state.session.lock().unwrap();
                if notice { hide_orb_notice(&mut session); }
                else { hide(session.control); }
                Ok(())
            }).await
        }
        "workspace" | "settings" => {
            let route = (action == "settings").then_some("settings");
            let alias = {
                let session = shared.session.lock().unwrap();
                session.slots.iter().filter(|(_, slot)| slot.usable.is_some())
                    .max_by_key(|(_, slot)| same_target(slot.host.as_ref(), session.last_daily_host.as_ref()))
                    .map(|(alias, _)| alias.clone()).unwrap_or_else(|| "A".to_owned())
            };
            dispatch_ui(app, move |ui| {
                ensure_surface(ui, &alias, "workspace")?;
                open_control_workspace(ui, &alias, route)
            }).await
        }
        _ => Err("unknown-viewer-action".into()),
    }
}

fn open_control_workspace(app: &AppHandle, alias: &str, route: Option<&'static str>) -> Result<(), String> {
    let shared = app.state::<Shared>();
    let invalidations = {
        let mut session = shared.session.lock().unwrap();
        if control_source(&session, "control-A").is_none() { return Err("viewer-not-active".into()); }
        let control = session.control;
        let slot = session.slots.get_mut(alias).ok_or("unknown-surface")?;
        let workspace = slot.workspace;
        let handle = hwnd(workspace.window);
        if !show_decorated(workspace) { return Err("viewer-window-unavailable".into()); }
        clear_transient(slot);
        hide(slot.companion);
        slot.handoff_surface = None;
        if let Some(route) = route {
            slot.route = route;
        } else if let Some(saved) = slot.surface_states.get("workspace") {
            slot.route = saved.route.unwrap_or("context");
            slot.view_state = saved.state.clone();
        } else {
            slot.route = "context";
        }
        slot.dock = Some(DockKind::Workspace);
        slot.dock_origin = slot.host.clone().filter(|host| slot.usable.is_some() && can_return_to(host, &shared.integration_targets));
        slot.dock_collapsed = false;
        unsafe { SetForegroundWindow(handle); }
        hide(control);
        let update = session.last.clone();
        apply_update(&mut session, update)
    };
    notify_invalidations(app, invalidations);
    if let Some(window) = app.get_webview_window(&format!("workspace-{alias}")) {
        let _ = window.set_focus();
        let _ = window.as_ref().set_focus();
        let _ = window.eval("window.dispatchEvent(new Event('ccv-m3-opened'));");
    }
    Ok(())
}

#[tauri::command]
fn gate_paste_link(window: WebviewWindow, shared: State<'_, Shared>) -> Result<String, String> {
    let session = shared.session.lock().unwrap();
    if session.mode != Mode::Daily || !window.label().starts_with("panel-") { return Err("clipboard-scope".into()); }
    let surface = session.slots.get(alias_for(window.label())).ok_or("clipboard-scope")?.panel;
    crate::daily::paste_link(surface.window)
}

fn cli_target(window: &WebviewWindow, shared: &Shared) -> Option<(HostTarget,u64)> {
    let session = shared.session.lock().unwrap();
    if session.mode != Mode::Daily || !window.label().starts_with("panel-") { return None; }
    let slot = session.slots.get(alias_for(window.label()))?;
    if !slot.panel_open || unsafe { GetForegroundWindow() } as isize != slot.panel.window { return None; }
    Some((slot.host.clone()?, slot.binding_generation))
}

#[tauri::command]
async fn gate_cli_info(window: WebviewWindow) -> Result<Value, String> {
    let shared = window.state::<Shared>();
    let target = cli_target(&window, &shared);
    let directory = target.as_ref().and_then(|(host, generation)| shared.services.cli_directory(Some(host), *generation));
    let executable = target.as_ref().and_then(|(host, _)| host::cli_for(host));
    let available = executable.is_some();
    let version = if let Some(executable) = executable {
        tauri::async_runtime::spawn_blocking(move || crate::daily::cli_version(&executable)).await.ok().flatten()
    } else { None };
    if !target.as_ref().is_some_and(|(host, generation)| cli_target(&window, &shared)
        .is_some_and(|(now, current)| current == *generation && same_target(Some(host), Some(&now))))
    {
        return Ok(json!({"available":false, "directory":null, "version":null, "model":null}));
    }
    let directory_available = directory.as_deref().is_some_and(|path| Path::new(path).is_absolute() && Path::new(path).is_dir());
    Ok(json!({"available":available, "directory":directory, "directoryAvailable":directory_available, "version":version, "model":null}))
}

#[tauri::command]
fn gate_cli_launch(window: WebviewWindow, shared: State<'_, Shared>, directory: String, model: Option<String>, sandbox: Option<String>) -> Result<Value, String> {
    if sandbox.as_deref().is_some_and(|mode| mode != "read-only") { return Err("cli-invalid-sandbox".into()); }
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_CONSOLE};
    let (host, generation) = cli_target(&window, &shared).ok_or("cli-unavailable")?;
    let confirmed = shared.services.cli_directory(Some(&host), generation).ok_or("cli-directory-unknown")?;
    let workspace = PathBuf::from(&confirmed);
    if directory != confirmed || !workspace.is_absolute() || !workspace.is_dir() { return Err("cli-directory-unavailable".into()); }
    let executable = host::cli_for(&host).ok_or("cli-not-installed")?;
    let mut command = std::process::Command::new(executable);
    command.current_dir(workspace).args(["--sandbox", "read-only"])
        .env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY")
        .env_remove("WEBVIEW2_USER_DATA_FOLDER")
        .creation_flags(CREATE_NEW_CONSOLE | CREATE_BREAKAWAY_FROM_JOB);
    let temp = crate::daily::cli_temp().map_err(|_| "cli-start-failed")?;
    command.env("TEMP", &temp).env("TMP", &temp);
    if let Some(model) = model.filter(|value| !value.is_empty()) {
        if model.len() > 96 || !model.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)) { return Err("cli-invalid-model".into()); }
        command.arg("--model").arg(model);
    }
    let child = command.spawn().map_err(|_| "cli-start-failed")?;
    Ok(json!({"launched":true,"pid":child.id()}))
}

fn create_surface(app: &AppHandle, folder: &Path, kind: &str, alias: &str, mode: Mode)
    -> Result<Surface, Box<dyn Error>>
{
    let standalone = mode == Mode::Standalone;
    let daily = mode == Mode::Daily;
    let workspace = kind == "workspace";
    let dock = workspace || kind == "companion";
    let control = kind == "control";
    let notice = kind == "notice";
    let decorated = standalone || workspace || control;
    let label = format!("{kind}-{alias}");
    let script = format!("window.CCV_GATE = {};window.CCV_SURFACE_VISIBLE={};",
        json!({"surface": kind, "windowAlias": alias}), !daily);
    let (width, height) = match kind {
        "bar" => (if daily { 338 } else { BAR_WIDTH }, BAR_HEIGHT),
        "orb" => if daily { (ORB_LABEL_SPACE,ORB_LABEL_SPACE) } else { (ORB_EDGE, ORB_EDGE) },
        "workspace" => (1260, 860),
        "companion" => (484, 710),
        "control" => (390, 255),
        "notice" => (270, 76),
        _ => if daily { (484,DAILY_PANEL_HEIGHT) } else { (PANEL_WIDTH, PANEL_HEIGHT) },
    };
    let page = if control || notice { "control.html" } else if dock { "workbench.html" } else if daily { "daily.html" } else { "index.html" };
    let page_loaded = Arc::new(AtomicBool::new(false));
    let load_status = page_loaded.clone();
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(if daily { "Codex Context Viewer" } else if standalone { "Codex Context Viewer M1 Gate" } else { "Context Viewer gate surface" })
        .data_directory(folder.to_owned())
        .initialization_script(&script)
        .inner_size(f64::from(width), f64::from(height))
        .decorations(decorated)
        .transparent(!decorated && (daily || kind != "panel"))
        .resizable(standalone || workspace)
        .focused(standalone && crate::PORTABLE_DATA.get().is_none())
        .focusable(kind == "panel" || dock || control)
        .skip_taskbar(!decorated)
        .visible(standalone)
        .devtools(false)
        .on_page_load(move |window, page| {
            if daily && page.event() == tauri::webview::PageLoadEvent::Finished {
                if let Ok(number) = window.hwnd() {
                    let number = hwnd(number.0 as isize);
                    let visible = unsafe { IsWindowVisible(number) != 0 && IsIconic(number) == 0 };
                    webviews::notify_page(&window, visible);
                    load_status.store(true, Ordering::Release);
                }
            }
        })
        .on_navigation(|url| url.scheme() == "tauri" || (
            matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost")
        ));
    let builder = if let Some(environment) = webviews::environment() {
        builder.with_environment(environment)
    } else { builder };
    let window = if workspace { builder.min_inner_size(624., 520.).center().build()? }
        else if control { builder.center().build()? }
        else { builder.build()? };
    let number = window.hwnd()?.0 as isize;
    webviews::register(&window, number, daily, page_loaded)?;
    if matches!(kind,"bar" | "orb" | "notice") {
        unsafe {
            let native = hwnd(number);
            let styles = GetWindowLongPtrW(native, GWL_EXSTYLE);
            SetWindowLongPtrW(native, GWL_EXSTYLE, styles | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
        }
    }
    if daily {
        let app = app.clone();
        let alias = alias.to_owned();
        let kind = kind.to_owned();
        window.on_window_event(move |event| match event {
            tauri::WindowEvent::Destroyed => {
                webviews::forget(number);
                let shared = app.state::<Shared>();
                let mut session = shared.session.lock().unwrap();
                if let Some(current) = managed_surface(&mut session, &alias, &kind) {
                    if current.window == number { *current = Surface::default(); }
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. } if dock || control => {
                api.prevent_close();
                let shared = app.state::<Shared>();
                let changed = {
                    let mut session = shared.session.lock().unwrap();
                    if control {
                        hide(session.control);
                        Vec::new()
                    } else {
                        if let Some(slot) = session.slots.get_mut(&alias) { clear_dock(slot); }
                        let update = session.last.clone();
                        apply_update(&mut session, update)
                    }
                };
                notify_invalidations(&app, changed);
            }
            _ => {}
        });
    }
    Ok(Surface { window: number, ..Surface::default() })
}

fn is_region_active(surface: Surface) -> bool {
    if surface.window == 0 || !surface.region_applied { return false; }
    unsafe {
        let target = CreateEllipticRgn(0, 0, 1, 1);
        if target.is_null() { return false; }
        let kind = GetWindowRgn(hwnd(surface.window), target);
        DeleteObject(target);
        kind != 0
    }
}

fn create_tray(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let control = MenuItem::with_id(app, "open-control", "打开 Viewer  /  Open Viewer", true, None::<&str>)?;
    let restore = MenuItem::with_id(app, "restore-orb", "显示悬浮圆球  /  Show orb", true, None::<&str>)?;
    let show_bar = MenuItem::with_id(app, "restore-bar", "显示控制条  /  Show bar", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "daily-exit", "退出 Viewer  /  Exit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&control, &restore, &show_bar, &exit])?;
    let mut pixels = Vec::with_capacity(32 * 32 * 4);
    for y in 0..32i32 { for x in 0..32i32 {
        let distance = (x * 2 - 31).pow(2) + (y * 2 - 31).pow(2);
        let pixel: [u8;4] = if (410..=690).contains(&distance) { [71, 123, 230, 255] }
            else if distance <= 107 { [71, 123, 230, 220] } else { [0, 0, 0, 0] };
        pixels.extend_from_slice(&pixel);
    } }
    TrayIconBuilder::with_id("viewer-daily")
        .icon(tauri::image::Image::new_owned(pixels, 32, 32))
        .tooltip("Codex Context Viewer")
        .menu(&menu).show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                show_control(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| {
            let patch = match event.id().as_ref() {
                "open-control" => { show_control(app); return; }
                "daily-exit" => { app.exit(0); return; }
                "restore-orb" => json!({"orbVisible":true}),
                "restore-bar" => json!({"barMode":"complete"}),
                _ => return,
            };
            if let Some(shared) = app.try_state::<Shared>() { let _ = gate_preferences(app.clone(), shared, patch); }
        }).build(app)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitReport {
    mode: &'static str,
    tauri_version: &'static str,
    webview_version: String,
    per_monitor_v2: bool,
    watch_released: bool,
    daily_tray_ready: bool,
    daily_recent_count: usize,
    fast_follow_frames: u64,
    orb_drag_frames: u64,
    win_events: u64,
    hooks: usize,
    slots: Vec<Value>,
    timeline: Vec<Value>,
    rendered: Vec<Value>,
    invalidations: Vec<Value>,
    identity_probes: Vec<Value>,
    render_events_dropped: u64,
    invalidations_dropped: u64,
    fixture: Vec<Value>,
    elapsed_ms: u64,
}

fn report(session: &Session, released: bool, identity_probes: Vec<Value>, daily_recent_count: usize) -> ExitReport {
    ExitReport {
        mode: session.mode.name(),
        tauri_version: tauri::VERSION,
        webview_version: session.webview_version.clone(),
        per_monitor_v2: session.per_monitor_v2,
        watch_released: released,
        daily_tray_ready: session.daily_tray_ready,
        daily_recent_count,
        fast_follow_frames: session.metrics.fast_follow_frames,
        orb_drag_frames: session.metrics.orb_drag_frames,
        win_events: session.metrics.win_events,
        hooks: session.metrics.hooks,
        slots: session.slots.iter().map(|(alias, slot)| json!({
            "alias": alias, "barReady": slot.bar.ready, "orbReady": slot.orb.ready, "panelReady": slot.panel.ready,
            "barRegion": slot.bar.region_applied, "orbRegion": slot.orb.region_applied,
            "anchorSamples": slot.anchor_samples, "maxAnchorErrorDip": slot.anchor_max_dip,
            "transitionSamples": slot.transition_samples, "transitionMaxErrorDip": slot.transition_max_dip,
            "bindingGeneration": slot.binding_generation,
            "windowGeneration": slot.host.as_ref().map_or(0, |host| host.window_generation),
            "focusReturns": slot.focus_returns,
        })).collect(),
        timeline: session.metrics.timeline.clone(),
        rendered: session.metrics.rendered.clone(),
        invalidations: session.metrics.invalidations.clone(),
        identity_probes,
        render_events_dropped: session.metrics.render_events_dropped,
        invalidations_dropped: session.metrics.invalidations_dropped,
        fixture: session.metrics.fixture.clone(),
        elapsed_ms: elapsed(session.began),
    }
}

pub fn run(options: Options, per_monitor_v2: bool) -> Result<(), Box<dyn Error>> {
    let version = tauri::webview_version().unwrap_or_else(|_| "unavailable".into());
    let services = if options.mode == Mode::Daily {
        Services::new_with_resume(options.data_root, options.identity_worker, &options.root, true)
    } else {
        Services::new(options.data_root, options.identity_worker, &options.root)
    };
    let orb_tracking = Arc::new(AtomicBool::new(false));
    let collection_path = (options.mode == Mode::Daily).then(|| options.root.join("viewer-collection-state.tmp"));
    let collection_on_exit = collection_path.clone();
    let follow_path = (options.mode == Mode::Daily).then(|| options.root.join("viewer-follow-state.tmp"));
    let follow_on_exit = follow_path.clone();
    let shutdown = Arc::new(AtomicBool::new(false));
    let setup_shutdown = shutdown.clone();
    let integration_targets = match &options.scope {
        Scope::Owned(targets) if options.mode == Mode::Fixture && std::env::var("CCV_M3_INTEGRATION").as_deref() == Ok("1") => targets.clone(),
        _ => Vec::new(),
    };
    let integration = !integration_targets.is_empty();
    let mode = if integration { Mode::Daily } else { options.mode };
    let gate_stop = (services.evidence_mode() || mode == Mode::Daily || crate::PORTABLE_DATA.get().is_some())
        .then(|| options.root.join("gate-stop.tmp"));
    let gate_show = (mode == Mode::Daily).then(|| options.root.join("gate-show.tmp"));
    let session = Arc::new(Mutex::new(Session {
        mode, began: Instant::now(), slots: BTreeMap::new(),
        metrics: Metrics::default(), last: Update::default(), webview_version: version, per_monitor_v2,
        preferences: if options.mode == Mode::Daily { Preferences::load(&preferences_path()) } else { Preferences::default() },
        daily_tray_ready: false,
        control: Surface::default(), notice: Surface::default(), notice_since: None,
        orb_tracking: orb_tracking.clone(),
        last_daily_host: None,
    }));
    let watcher = Arc::new(Mutex::new(None::<Watcher>));
    let for_setup = watcher.clone();
    let scope = options.scope;
    let folder = options.root.join("webview");
    let finish_path = options.root.join("result.json");
    let ready_path = options.root.join("webview-ready.tmp");
    let setup_session = session.clone();
    let deadline = options.deadline_ms;

    let app = tauri::Builder::default()
        .manage(Shared { session: session.clone(), services, ready_path, webview_path: folder.clone(),
            workbench_layout: Mutex::new(if mode == Mode::Daily && !integration { crate::workbench_store::load_layout() } else { Value::Null }),
            analytics_settings: Mutex::new(if mode == Mode::Daily && !integration { crate::m3_settings::read() } else { Value::Null }),
            integration_targets: integration_targets.clone() })
        .invoke_handler(tauri::generate_handler![gate_snapshot, gate_action, gate_orb_label, gate_rendered, gate_pin, gate_unpin,
            gate_navigate, gate_preferences, gate_pin_recent, gate_search_sessions, gate_quick_match, gate_refresh, gate_paste_link, gate_cli_info, gate_cli_launch,
            gate_control_snapshot, gate_control_action, gate_surface_state,
            gate_m3_snapshot, gate_m3_analytics, gate_m3_archive_preview, gate_m3_action, gate_m3_fixture_ack, release_state, release_action])
        .setup(move |app| {
            let aliases: &[&str] = if mode == Mode::Standalone { &["standalone"] } else { &["A", "B"] };
            let surfaces: &[&str] = match mode {
                Mode::Standalone => &["panel"],
                Mode::Daily => &[],
                _ => &["bar", "orb", "panel"],
            };
            for &alias in aliases {
                setup_session.lock().unwrap().slots.insert(alias.into(), Slot {
                    status: if mode == Mode::Standalone { "standalone" } else { "waiting" },
                    ..Slot::default()
                });
            }
            // WebView2 creation pumps the Windows queue. The page may reach
            // gate_action before build returns, so do not hold Session here.
            for &alias in aliases {
                for &kind in surfaces {
                    let mut window = create_surface(app.handle(), &folder, kind, alias, mode)?;
                    let mut session = setup_session.lock().unwrap();
                    let slot = session.slots.get_mut(alias).unwrap();
                    let previous = surface_mut(slot, &format!("{kind}-{alias}"));
                    window.ready |= previous.ready;
                    *previous = window;
                }
            }
            if mode != Mode::Standalone {
                let update_session = setup_session.clone();
                let app_handle = app.handle().clone();
                let tracking_queue = Arc::new(Mutex::new(PendingTracking::default()));
                *for_setup.lock().unwrap() = Some(Watcher::start(scope.clone(), orb_tracking.clone(), move |event| {
                    let state = update_session.clone();
                    let ui = app_handle.clone();
                    match event {
                        WatchUpdate::Full(mut update) => {
                            if let Some(previous) = tracking_queue.lock().unwrap().latest.take() {
                                update.content_windows.extend(previous.content_windows);
                            }
                            let _ = app_handle.run_on_main_thread(move || {
                                full_update(&ui, update);
                            });
                        }
                        WatchUpdate::Track(tracking) => {
                            let ticket = tracking_queue.lock().unwrap().push(tracking);
                            let Some(ticket) = ticket else { return; };
                            let queued = tracking_queue.clone();
                            let _ = app_handle.run_on_main_thread(move || {
                                let tracking = queued.lock().unwrap().take(ticket);
                                if let Some(tracking) = tracking {
                                    let changed = apply_tracking(&mut state.lock().unwrap(), tracking);
                                    notify_invalidations(&ui, changed);
                                }
                            });
                        }
                    }
                }).map_err(io::Error::other)?);
            }
            if mode == Mode::Fixture && !options.force_test {
                let Scope::Owned(hosts) = scope.clone() else { return Err("fixture-hosts-unavailable".into()); };
                start_fixture(app.handle().clone(), setup_session.clone(), hosts);
            }
            if mode == Mode::Daily {
                if !integration { create_tray(app.handle())?; }
                setup_session.lock().unwrap().daily_tray_ready = !integration;
                // Daily mode is ready to follow, including before a host is
                // present. It must not need a hidden WebView to signal that.
                let shared = app.state::<Shared>();
                crate::m3_cli::atomic_text(&shared.ready_path, "ready")?;
            }
            if integration {
                let show = gate_show.clone().ok_or("fixture-control-path-unavailable")?;
                start_m3_fixture(app.handle().clone(), setup_session.clone(), integration_targets.clone(), show);
            }
            if deadline.is_some() || gate_stop.is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    if let Some(path) = gate_stop {
                        let began = Instant::now();
                        let mut marker = None;
                        let mut follow_marker = None;
                        let mut health_seen = None;
                        while deadline.is_none_or(|ms| began.elapsed() < Duration::from_millis(ms)) && !path.is_file() {
                            if setup_shutdown.load(Ordering::Acquire) { return; }
                            if let Some(path) = &gate_show {
                                if path.is_file() && crate::no_reparse(path).is_ok() && std::fs::remove_file(path).is_ok() {
                                    let ui = handle.clone();
                                    let _ = handle.run_on_main_thread(move || show_control(&ui));
                                }
                            }
                            if let Some(path) = &collection_path {
                                if health_seen.is_none_or(|seen: Instant| seen.elapsed() >= Duration::from_millis(500)) {
                                    health_seen = Some(Instant::now());
                                    let health = handle.state::<Shared>().services.collection_health();
                                    let status = match health["state"].as_str() {
                                        Some("active") => "ready",
                                        Some("indexing") => "starting",
                                        Some("paused") => "paused",
                                        _ => "unavailable",
                                    };
                                    if marker != Some(status) && crate::m3_cli::atomic_text(path, status).is_ok() {
                                        marker = Some(status);
                                    }
                                    if let Some(path) = &follow_path {
                                        let state = handle.state::<Shared>();
                                        let host_available = state.session.lock().unwrap().slots.values().any(|slot| slot.usable.is_some());
                                        let follow = match status {
                                            "paused" => "paused",
                                            _ if !host_available => "waiting",
                                            "unavailable" => "unavailable",
                                            _ => "following",
                                        };
                                        if follow_marker != Some(follow) && crate::m3_cli::atomic_text(path, follow).is_ok() {
                                            follow_marker = Some(follow);
                                        }
                                    }
                                    if setup_shutdown.load(Ordering::Acquire) {
                                        for status_path in [collection_path.as_ref(),follow_path.as_ref()].into_iter().flatten() {
                                            if crate::no_reparse(status_path).is_ok() { let _ = std::fs::remove_file(status_path); }
                                        }
                                        return;
                                    }
                                }
                            }
                            std::thread::sleep(Duration::from_millis(65));
                        }
                    } else if let Some(ms) = deadline {
                        std::thread::sleep(Duration::from_millis(ms));
                    }
                    handle.exit(0);
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(move |handle, event| {
        if let RunEvent::ExitRequested { code: None, api, .. } = &event {
            if mode == Mode::Daily { api.prevent_exit(); }
        }
        if matches!(event, RunEvent::Exit) {
            shutdown.store(true, Ordering::Release);
            for path in [collection_on_exit.as_ref(),follow_on_exit.as_ref()].into_iter().flatten() {
                if crate::no_reparse(path).is_ok() { let _ = std::fs::remove_file(path); }
            }
            let released = watcher.lock().unwrap().take().map_or(true, |mut watch| watch.stop());
            let shared = handle.state::<Shared>();
            webviews::shutdown();
            let daily_recent_count = if mode == Mode::Daily {
                shared.services.recent_sessions().as_array().map_or(0, Vec::len)
            } else { 0 };
            shared.services.shutdown();
            let record = report(&session.lock().unwrap(), released, shared.services.identity_probes(), daily_recent_count);
            if let Ok(text) = serde_json::to_vec_pretty(&record) {
                let _ = std::fs::write(&finish_path, text);
            }
        }
    });
    Ok(())
}

fn start_m3_fixture(app: AppHandle, session: Arc<Mutex<Session>>, hosts: Vec<(isize,u32)>, show: PathBuf) {
    use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
    std::thread::spawn(move || {
        use std::io::Write;
        let progress = app.state::<Shared>().ready_path.with_file_name("fixture-progress.txt");
        let note = |line: &str| {
            if let Ok(mut file) = std::fs::OpenOptions::new().append(true).create(true).open(&progress) {
                let _ = writeln!(file, "{line}");
            }
        };
        note("owned fixture started");
        let Some(&(owned_hwnd, owned_pid)) = hosts.first() else { app.exit(1); return; };
        let ready = until(7000, || {
            let state = session.lock().unwrap();
            state.slots.get("A").is_some_and(|slot| slot.bar.ready && slot.orb.ready && slot.host.as_ref()
                .is_some_and(|target| target.hwnd == owned_hwnd && target.pid == owned_pid)
                && [slot.panel, slot.workspace, slot.companion].iter().all(|surface| surface.window == 0))
                && state.slots.get("B").is_some_and(|slot| {
                    [slot.panel, slot.workspace, slot.companion].iter().all(|surface| surface.window == 0)
                        && (hosts.len() > 1 || (slot.bar.window == 0 && slot.orb.window == 0))
                })
                && state.control.window == 0 && state.notice.window == 0
        });
        fixture_result(&session,"m3-owned-window-registered","A",ready);
        let focused = ready && until(1100, || fixture::activate_owned(owned_hwnd,owned_pid));
        fixture_result(&session,"m3-owned-host-focused","A",focused);
        note(if focused { "owned host focused" } else { "owned host focus unavailable" });
        if !focused { app.exit(1); return; }

        let expected_state = json!({"filters":{"source":"cli"},"selectedTurn":"owned-turn","scroll":{"tokens":42}});
        let open_ui = app.clone();
        if app.run_on_main_thread(move || {
            let _ = open_panel_action(&open_ui, "bar-A", None);
        }).is_err() { app.exit(1); return; }
        let compact_open = until(1800, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            slot.panel_open && slot.panel.ready && visibility(slot.panel) && fixture::foreground() == slot.panel.window
        });
        fixture_result(&session,"m3-compact-open","A",compact_open);
        note(if compact_open { "compact shown" } else { "compact unavailable" });
        if !compact_open { app.exit(1); return; }

        let send = |kind: &str, action: &str, route: Option<&str>, state: Option<Value>| {
            let payload = json!({"action":action,"route":route,"state":state});
            app.get_webview_window(&format!("{kind}-A")).is_some_and(|window| window.eval(format!(
                "window.__TAURI__.core.invoke('gate_m3_action',{payload}).catch(()=>{{}});"
            )).is_ok())
        };
        let workspace = send("panel","workspace",Some("tokens"),Some(expected_state.clone())) && until(9000, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            slot.dock == Some(DockKind::Workspace) && visibility(slot.workspace) && !visibility(slot.panel)
                && fixture::foreground() == slot.workspace.window && slot.route == "tokens" && slot.view_state == expected_state
        });
        fixture_result(&session,"m3-workspace-activated-and-handoff","A",workspace);
        note(if workspace { "workspace shown" } else { "workspace unavailable" });
        if !workspace { app.exit(1); return; }

        let collapsed = send("workspace","collapse",None,None) && until(1400, || session.lock().unwrap().slots["A"].dock_collapsed);
        let expanded = send("workspace","expand",None,None) && until(1400, || !session.lock().unwrap().slots["A"].dock_collapsed);
        fixture_result(&session,"m3-workspace-collapse-expand","A",collapsed && expanded);
        let companion = send("workspace","companion",None,None) && until(9000, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            slot.dock == Some(DockKind::Companion) && visibility(slot.companion)
                && !visibility(slot.workspace) && !visibility(slot.panel) && fixture::foreground() == slot.companion.window
                && slot.route == "tokens" && slot.view_state == expected_state
        });
        fixture_result(&session,"m3-companion-exclusive-scope","A",companion);
        note(if companion { "companion shown" } else { "companion unavailable" });
        if !companion { app.exit(1); return; }

        let clipboard_at_start = unsafe { GetClipboardSequenceNumber() };
        let copied = app.get_webview_window("companion-A").is_some_and(|window| window.eval(
            "window.__TAURI__.core.invoke('gate_m3_action',{action:'copy-link'}).then(()=>window.__TAURI__.core.invoke('gate_m3_fixture_ack',{caseName:'copy-unbound-resolved'})).catch((error)=>window.__TAURI__.core.invoke('gate_m3_fixture_ack',{caseName:error==='unverified-thread'?'copy-unbound-guarded':'copy-rejected-other'}));"
        ).is_ok());
        let clipboard_guard = copied && until(1600, || session.lock().unwrap().metrics.fixture.iter()
            .any(|row| row["case"].as_str() == Some("copy-unbound-guarded")))
            && unsafe { GetClipboardSequenceNumber() } == clipboard_at_start;
        fixture_result(&session,"m3-no-clipboard-write-without-bound-thread","A",clipboard_guard);

        let focus_only = send("companion", "return-host", None, None) && until(1500, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            fixture::foreground() == owned_hwnd && slot.dock == Some(DockKind::Companion) && visibility(slot.companion)
        });
        fixture_result(&session,"p0-companion-return-keeps-view-open","A",focus_only);
        let focus_companion = || {
            let fixture_session = session.clone();
            app.run_on_main_thread(move || {
                let companion = fixture_session.lock().unwrap().slots["A"].companion;
                if visibility(companion) { unsafe { SetForegroundWindow(hwnd(companion.window)); } }
            }).is_ok() && until(1500, || fixture::foreground() == session.lock().unwrap().slots["A"].companion.window)
        };
        let companion_refocused = focus_only && focus_companion();
        let returned_to_compact = send("companion","compact",None,None) && until(2000, || {
            let state = session.lock().unwrap(); let slot = &state.slots["A"];
            slot.dock.is_none() && visibility(slot.panel) && !visibility(slot.companion)
                && fixture::foreground() == slot.panel.window && slot.view_state == expected_state
        });
        fixture_result(&session,"m3-compact-restored-route-filter-scroll","A",returned_to_compact);
        let restored = send("panel","return-host",None,None) && until(1500, || {
            let state = session.lock().unwrap(); let slot = &state.slots["A"];
            fixture::foreground() == owned_hwnd && !visibility(slot.panel) && !visibility(slot.workspace) && !visibility(slot.companion)
                && fixture::is_target(owned_hwnd,owned_pid)
        });
        fixture_result(&session,"m3-returns-to-exact-owned-host","A",restored);
        note(if restored { "returned to owned host" } else { "return focus unavailable" });
        let fixture_ui = app.clone();
        let reopened = restored && app.run_on_main_thread(move || {
            let _ = open_panel_action(&fixture_ui, "bar-A", None);
        }).is_ok() && until(1500, || fixture::foreground() == session.lock().unwrap().slots["A"].panel.window)
            && send("panel", "companion", None, None) && until(2000, || fixture::foreground() == session.lock().unwrap().slots["A"].companion.window);
        let closed = reopened && send("companion","close-companion",None,None) && until(1500, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            fixture::foreground() == owned_hwnd && slot.dock.is_none() && !visibility(slot.companion)
        });
        fixture_result(&session,"p0-companion-closes-only-on-separate-action","A",closed);

        let control_shown = closed && crate::no_reparse(&show).is_ok() && std::fs::write(&show, b"show").is_ok() && until(2200, || {
            let state = session.lock().unwrap();
            !show.exists() && visibility(state.control) && fixture::foreground() == state.control.window
        });
        fixture_result(&session,"p0-repeat-launch-shows-one-control-window","A",control_shown);
        let control_settings = control_shown && app.get_webview_window("control-A").is_some_and(|window| window.eval(
            "window.__TAURI__.core.invoke('gate_control_action',{action:'settings'}).catch(()=>{});"
        ).is_ok()) && until(3000, || {
            let state = session.lock().unwrap();
            let slot = &state.slots["A"];
            !visibility(state.control) && slot.dock == Some(DockKind::Workspace) && visibility(slot.workspace)
                && fixture::foreground() == slot.workspace.window && slot.route == "settings"
        });
        fixture_result(&session,"p0-control-opens-settings-directly","A",control_settings);
        let control_returns = control_settings && send("workspace", "return-host", None, None)
            && until(1500, || fixture::foreground() == owned_hwnd);
        fixture_result(&session,"p0-control-workbench-returns-to-the-owned-host","A",control_returns);
        app.exit(if collapsed && expanded && clipboard_guard && companion_refocused && returned_to_compact && restored && closed && control_returns { 0 } else { 1 });
    });
}

#[tauri::command]
fn gate_m3_fixture_ack(window: WebviewWindow, shared: State<'_, Shared>, case_name: String) {
    if shared.integration_targets.is_empty() || !window.label().starts_with("companion-") { return; }
    if matches!(case_name.as_str(),"copy-unbound-guarded" | "copy-unbound-resolved" | "copy-rejected-other") {
        fixture_result(&shared.session,&case_name,alias_for(window.label()),case_name == "copy-unbound-guarded");
    }
}

fn start_fixture(app: AppHandle, session: Arc<Mutex<Session>>, hosts: Vec<(isize, u32)>) {
    std::thread::spawn(move || {
        use crate::fixture::{self, Gesture};
        use std::time::Duration;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_ESCAPE, VK_RETURN, VK_SPACE, VK_TAB};
        let web_ready = until(7000, || session.lock().unwrap().slots.values()
            .all(|slot| slot.bar.ready && slot.orb.ready && slot.panel.ready));
        fixture_result(&session, "webview-ready", "both", web_ready);
        for (index, &(host, pid)) in hosts.iter().enumerate() {
            let alias = ["A", "B"][index];
            let focused = fixture::activate_owned(host, pid) && until(1500, || {
                let state = session.lock().unwrap();
                let slot = &state.slots[alias];
                slot.status == "visible" && visibility(slot.orb) && slot.anchor_samples > 0
            });
            let (bar, orb, panel, dpi, samples, error) = {
                let state = session.lock().unwrap();
                let slot = &state.slots[alias];
                (slot.bar, slot.orb, slot.panel, slot.dpi, slot.anchor_samples, slot.anchor_max_dip)
            };
            let region = is_region_active(bar) && is_region_active(orb);
            fixture_result(&session, "focus-region-anchor", alias, focused && region && samples > 0 && error <= 4.0);
            if !focused { continue; }
            if alias == "A" {
                let viewer_pid = std::process::id();
                let center = POINT { x: orb.frame.left + orb.frame.width() / 2, y: orb.frame.top + orb.frame.height() / 2 };
                let empty = POINT { x: orb.frame.left + 5, y: center.y };
                let corner = POINT { x: bar.frame.left + 1, y: bar.frame.top + 1 };
                let frame = host::visible_frame(host).unwrap();
                let host_caption = POINT { x: frame.right - dip(20, dpi), y: frame.top + dip(14, dpi) };
                let bar_hit = POINT { x: bar.frame.left + dip(28, dpi), y: bar.frame.top + dip(18, dpi) };
                let windows_match = fixture::hit(center) == orb.window && fixture::hit(bar_hit) == bar.window
                    && fixture::hit(empty) == host && fixture::hit(corner) == host && fixture::hit(host_caption) == host;
                fixture_result(&session, "rounded-region-gap-and-caption-hit", alias, windows_match);
                let before = fixture::counters(host, pid);
                let drag_point = POINT { x: empty.x + 12, y: empty.y + 14 };
                let hit_deliveries = fixture::mouse(host, pid, empty, Gesture::Click)
                    && fixture::mouse(host, pid, empty, Gesture::Wheel)
                    && fixture::mouse(host, pid, empty, Gesture::Drag(drag_point));
                let after = fixture::counters(host, pid);
                let input_received = before.zip(after).is_some_and(|(old, current)|
                    (0..3).all(|index| current[index] > old[index]));
                fixture_result(&session, "host-click-wheel-drag-delivered", alias, hit_deliveries && input_received);

                let expanded = fixture::mouse(orb.window, viewer_pid, center, Gesture::Click)
                    && until(1200, || session.lock().unwrap().slots[alias].expanded);
                let six_hits = expanded && (0..6).all(|index| {
                    let angle = (f64::from(index) * 60.0 - 90.0).to_radians();
                    let offset = f64::from(dip(39, dpi));
                    let point = POINT { x: center.x + (angle.cos() * offset).round() as i32,
                        y: center.y + (angle.sin() * offset).round() as i32 };
                    fixture::hit(point) == orb.window
                });
                fixture_result(&session, "six-petal-native-hit", alias, six_hits && fixture::foreground() == host);
                if expanded { fixture::mouse(orb.window, viewer_pid, center, Gesture::Click); }
                let dragged = fixture::mouse(orb.window, viewer_pid, center,
                    Gesture::Drag(POINT { x: center.x - 15, y: center.y - 5 }))
                    && until(1000, || session.lock().unwrap().slots[alias].orb.frame != orb.frame);
                fixture_result(&session, "webview-orb-drag", alias, dragged && fixture::foreground() == host);

                let open_panel = || fixture::mouse(bar.window, viewer_pid, bar_hit, Gesture::Click)
                    && until(1500, || fixture::foreground() == panel.window && visibility(panel)
                        && session.lock().unwrap().slots[alias].panel_focus_ready);
                let first_open = open_panel();
                fixture_result(&session, "webview-bar-opens-focused-panel", alias, first_open);
                let escape = first_open && fixture::key(panel.window, viewer_pid, VK_ESCAPE as u8)
                    && until(1500, || fixture::foreground() == host && !visibility(panel));
                fixture_result(&session, "escape-returns-host-focus", alias, escape);
                for (key, name) in [(VK_RETURN, "tab-enter-panel-action"), (VK_SPACE, "tab-space-panel-action")] {
                    let check = open_panel() && fixture::key(panel.window, viewer_pid, VK_TAB as u8)
                        && fixture::key(panel.window, viewer_pid, key as u8)
                        && until(1000, || fixture::foreground() == host && !visibility(panel));
                    fixture_result(&session, name, alias, check);
                    if visibility(panel) { fixture::key(panel.window, viewer_pid, VK_ESCAPE as u8); }
                }

                if let Some(&(cover, cover_pid)) = hosts.get(1) {
                    if visibility(panel) || fixture::foreground() != host {
                        let state = session.clone();
                        let _ = app.run_on_main_thread(move || {
                            let mut state = state.lock().unwrap();
                            let _ = apply_action(&mut state, "panel-A", "close-panel", None);
                        });
                        until(400, || !visibility(panel));
                        fixture::activate_owned(host, pid);
                    }
                    let original = fixture::bounds(cover);
                    let overlap = pane_frame(bar.frame.left - 5, bar.frame.top - 5, 333, 210);
                    let covered = original.is_some() && fixture::set_bounds(cover, cover_pid, overlap, Some(true))
                        && until(1500, || session.lock().unwrap().slots[alias].status == "occluded");
                    fixture_result(&session, "other-owned-host-obscures-focus", alias, covered && !visibility(bar));
                    if let Some(original) = original {
                        fixture::set_bounds(cover, cover_pid, original, Some(false));
                    }
                    fixture_result(&session, "uncover-restores-control", alias,
                        until(1500, || session.lock().unwrap().slots[alias].status == "visible"));
                }
            } else if let Some(original) = fixture::bounds(host) {
                let before = dpi;
                let work_areas = host::monitors();
                let center = original.left + original.width() / 2;
                if let Some(other) = work_areas.into_iter().find(|area| center < area.left || center >= area.right) {
                    let destination = pane_frame(other.left + 35, other.top + 32, original.width(), original.height());
                    let samples_before = session.lock().unwrap().slots[alias].anchor_samples;
                    let crossed = fixture::set_bounds(host, pid, destination, None) && until(1500, || {
                        let state = session.lock().unwrap();
                        let slot = &state.slots[alias];
                        slot.anchor_samples > samples_before && slot.status == "visible" && slot.dpi != before && slot.bar.frame.left >= other.left
                            && slot.bar.frame.right <= other.right && slot.anchor_max_dip <= 4.0
                    });
                    fixture_result(&session, "cross-screen-dpi-anchor", alias, crossed);
                    fixture::set_bounds(host, pid, original, None);
                }
                let narrow = pane_frame(original.left, original.top, dip(325, before), original.height());
                let samples_before = session.lock().unwrap().slots[alias].anchor_samples;
                let narrow_ok = fixture::set_bounds(host, pid, narrow, None) && until(1200, || {
                    let state = session.lock().unwrap();
                    let slot = &state.slots[alias];
                    slot.anchor_samples > samples_before && slot.status == "visible" && slot.anchor_max_dip <= 4.0
                        && fixture::bounds(host).is_some_and(|bounds| bounds.width() == narrow.width())
                });
                fixture_result(&session, "narrow-anchor", alias, narrow_ok);
                fixture::set_bounds(host, pid, original, None);
                if fixture::is_target(host, pid) {
                    unsafe { ShowWindow(hwnd(host), SW_MAXIMIZE); }
                    let max_ok = until(1400, || unsafe { IsZoomed(hwnd(host)) != 0 } && {
                        let state = session.lock().unwrap();
                        state.slots[alias].status == "visible" && state.slots[alias].anchor_max_dip <= 4.0
                    });
                    fixture_result(&session, "maximized-anchor", alias, max_ok);
                    unsafe { ShowWindow(hwnd(host), SW_RESTORE); }
                    fixture::set_bounds(host, pid, original, None);
                    std::thread::sleep(Duration::from_millis(250));
                    unsafe { ShowWindow(hwnd(host), SW_MINIMIZE); }
                    let minimized = until(1500, || session.lock().unwrap().slots[alias].status == "minimized" && !visibility(bar));
                    fixture_result(&session, "minimize-hides-overlay", alias, minimized);
                    unsafe { ShowWindow(hwnd(host), SW_RESTORE); }
                    fixture::set_bounds(host, pid, original, None);
                    let restored = fixture::activate_owned(host, pid) && until(1500, || {
                        session.lock().unwrap().slots[alias].status == "visible" && fixture::bounds(host) == Some(original)
                    });
                    fixture_result(&session, "restore-position-and-visibility", alias, restored);
                }
            }
        }
        fixture_result(&session, "both-owned-hosts-alive-before-exit", "both",
            hosts.iter().all(|&(window, pid)| fixture::is_target(window, pid)));
        app.exit(0);
    });
}

fn until(milliseconds: u64, condition: impl Fn() -> bool) -> bool {
    use std::time::Duration;
    let end = Instant::now() + Duration::from_millis(milliseconds);
    loop {
        if condition() { return true; }
        if Instant::now() >= end { return false; }
        std::thread::sleep(Duration::from_millis(45));
    }
}

fn fixture_result(session: &Mutex<Session>, case: &str, alias: &str, pass: bool) {
    session.lock().unwrap().metrics.fixture.push(json!({"case": case, "alias": alias, "pass": pass}));
}
