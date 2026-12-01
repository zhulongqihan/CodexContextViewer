use crate::host::{dip, hwnd, Frame};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, io, path::{Path, PathBuf}};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub theme: String,
    pub locale: String,
    pub bar_mode: String,
    pub bar_offset: [i32; 2],
    pub orb_visible: bool,
    pub orb_position: Option<[i32; 2]>,
    pub orb_position_ratio: Option<[u16; 2]>,
    pub quota_period: String,
    pub usage_view: String,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: "system".into(), locale: "zh-CN".into(), bar_mode: "complete".into(), bar_offset: [0, 0],
            orb_visible: true, orb_position: None, orb_position_ratio: None, quota_period: "auto".into(), usage_view: "tokens".into(),
        }
    }
}

impl Preferences {
    fn valid(&self) -> bool {
        matches!(self.theme.as_str(), "system" | "light" | "dark") &&
            matches!(self.locale.as_str(), "zh-CN" | "zh-TW" | "en") &&
            matches!(self.bar_mode.as_str(), "complete" | "compact" | "hidden") &&
            matches!(self.quota_period.as_str(), "auto" | "short" | "week" | "both") &&
            matches!(self.usage_view.as_str(), "tokens" | "models" | "cost" | "requests") &&
            (-360..=360).contains(&self.bar_offset[0]) && (-4..=4).contains(&self.bar_offset[1]) &&
            self.orb_position.is_none_or(|[x, y]| (0..=16384).contains(&x) && (0..=16384).contains(&y)) &&
            self.orb_position_ratio.is_none_or(|[x, y]| x <= 10_000 && y <= 10_000)
    }

    pub fn merged(&self, patch: Value) -> Result<Self, String> {
        let patch = patch.as_object().ok_or("settings-invalid")?;
        let mut combined = serde_json::to_value(self).map_err(|_| "settings-invalid")?;
        let combined = combined.as_object_mut().ok_or("settings-invalid")?;
        if patch.keys().any(|name| !combined.contains_key(name)) { return Err("settings-invalid".into()); }
        combined.extend(patch.clone());
        if patch.contains_key("orbPosition") && !patch.contains_key("orbPositionRatio") {
            combined.insert("orbPositionRatio".into(), Value::Null);
        }
        let next: Self = serde_json::from_value(Value::Object(combined.clone())).map_err(|_| "settings-invalid")?;
        if next.valid() { Ok(next) } else { Err("settings-invalid".into()) }
    }

    pub fn load(path: &Path) -> Self {
        if crate::no_reparse(path).is_err() || !fs::metadata(path).is_ok_and(|file| file.is_file() && file.len() < 8192) {
            return Self::default();
        }
        fs::read(path).ok().and_then(|data| serde_json::from_slice::<Self>(&data).ok())
            .filter(Self::valid).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let parent = path.parent().ok_or_else(|| io::Error::other("settings-parent"))?;
        let staging = parent.join(format!("prefs-{}.tmp", std::process::id()));
        crate::no_reparse(path)?;
        crate::no_reparse(&staging)?;
        fs::create_dir_all(parent)?;
        let content = serde_json::to_vec_pretty(self)?;
        fs::write(&staging, content)?;
        if let Err(error) = fs::rename(&staging, path) {
            let _ = fs::remove_file(staging);
            return Err(error);
        }
        Ok(())
    }
}

const BAR_HYSTERESIS: i32 = 20;

fn bar_style(preference: &str, usable_dip: i32, previous: &str) -> &'static str {
    if preference == "hidden" { return "hidden"; }
    let compact_at = match previous {
        "complete" | "compact" => 640 - BAR_HYSTERESIS,
        "entry" => 640 + BAR_HYSTERESIS,
        _ => 640,
    };
    let complete_at = match previous {
        "complete" => 1000 - BAR_HYSTERESIS,
        "compact" | "entry" => 1000 + BAR_HYSTERESIS,
        _ => 1000,
    };
    if usable_dip < compact_at { return "entry"; }
    if preference == "compact" || usable_dip < complete_at { return "compact"; }
    "complete"
}

// Electron reports its draggable title area as HTCAPTION. The tested Store
// build draws custom caption buttons outside the system caption-button rect.
pub fn caption_band(window: isize, frame: Frame, usable: Frame, dpi: u32, known: Option<Frame>) -> (Option<Frame>, bool) {
    use std::time::{Duration, Instant};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HTCAPTION, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_NCHITTEST};

    let top = frame.top + dip(7, dpi);
    let bottom = frame.top + dip(35, dpi);
    if top < usable.top || bottom > usable.bottom { return (None, false); }
    let rows = [top, frame.top + dip(14, dpi), frame.top + dip(21, dpi), frame.top + dip(28, dpi), bottom - 1];
    let start = Instant::now();
    let budget = Duration::from_millis(62);
    let step = dip(6, dpi).max(1);
    let margin = dip(8, dpi);
    let mut run_right = None;
    let mut best = None;
    let mut failed_query = false;
    let mut contradicted = false;
    let mut x = usable.right - margin;
    while x >= usable.left + margin && start.elapsed() < budget {
        let clear = rows.iter().all(|&y| {
            if start.elapsed() >= budget {
                failed_query = true;
                return false;
            }
            let packed = usize::from(x as u16) | (usize::from(y as u16) << 16);
            let mut result = 0usize;
            let answered = unsafe { SendMessageTimeoutW(hwnd(window), WM_NCHITTEST, 0, packed as isize,
                SMTO_ABORTIFHUNG | SMTO_BLOCK, 8, &mut result) };
            if answered == 0 {
                failed_query = true;
                return false;
            }
            if result != HTCAPTION as usize {
                contradicted |= known.is_some_and(|band| x >= band.left && x < band.right);
                return false;
            }
            true
        });
        if failed_query { break; }
        if clear {
            let right = *run_right.get_or_insert(x);
            let candidate = Frame { left: x + step, top, right: right - step, bottom };
            if candidate.width() > 0 && best.is_none_or(|old: Frame| candidate.width() > old.width()) {
                best = Some(candidate);
                if candidate.width() >= dip(718, dpi) { break; }
            }
        } else {
            run_right = None;
        }
        x -= step;
    }
    prefer_verified_caption(known, best, failed_query || start.elapsed() >= budget, contradicted)
}

fn prefer_verified_caption(known: Option<Frame>, observed: Option<Frame>, interrupted: bool, contradicted: bool) -> (Option<Frame>, bool) {
    let retained = known.filter(|last| interrupted && !contradicted && observed.is_none_or(|band| band.width() < last.width()));
    (retained.or(observed), retained.is_none())
}

pub fn title_bar(preference: &str, usable_dip: i32, band: Frame, dpi: u32, offsets: [i32; 2], occluders: &[Frame], previous: &str) -> Option<(&'static str, Frame)> {
    let variant = bar_style(preference, usable_dip, previous);
    let candidates = match variant {
        "complete" => &[("complete",338),("compact",218),("entry",42)][..],
        "compact" => &[("compact",218),("entry",42)],
        "entry" => &[("entry",42)],
        _ => &[],
    };
    let height = dip(24,dpi).min(band.height());
    if height <= 0 { return None; }
    let top = (band.top + (band.height() - height)/2 + dip(offsets[1],dpi)).clamp(band.top, band.bottom - height);
    let clearance = dip(5, dpi);
    let mut gaps = vec![(band.left,band.right)];
    for cover in occluders.iter().filter(|cover| cover.top < top + height && cover.bottom > top) {
        let mut next = Vec::with_capacity(gaps.len() + 1);
        let blocked = (cover.left.saturating_sub(clearance), cover.right.saturating_add(clearance));
        for (left,right) in gaps {
            if blocked.1 <= left || blocked.0 >= right { next.push((left,right)); }
            else {
                if left < blocked.0 { next.push((left,blocked.0)); }
                if blocked.1 < right { next.push((blocked.1,right)); }
            }
        }
        gaps = next;
    }
    let rank = |name: &str| match name { "complete" => 3, "compact" => 2, "entry" => 1, _ => 0 };
    for &(variant, span) in candidates {
        let width = dip(span, dpi);
        // Shrink immediately when measured safe space is lost. Expand only
        // with spare room so tiny changes at a caption edge do not flash.
        let min_gap = width + if rank(previous) != 0 && rank(variant) > rank(previous) { dip(BAR_HYSTERESIS, dpi) } else { 0 };
        let target = band.right - width - dip(18,dpi) + dip(offsets[0],dpi);
        if let Some(left) = gaps.iter().filter(|(left,right)| right - left >= min_gap)
            .map(|&(left,right)| target.clamp(left, right - width)).min_by_key(|&left| target.abs_diff(left))
        {
            return Some((variant, Frame { left, top, right: left + width, bottom: top + height }));
        }
    }
    None
}

pub fn preferences_path() -> PathBuf {
    crate::runtime_root().join("daily").join("preferences.json")
}

pub fn cli_command(executable: &Path) -> io::Result<std::process::Command> {
    let daily = crate::runtime_root().join("daily");
    let home = daily.join("cli-home");
    let temp = cli_temp()?;
    crate::no_reparse(&home)?;
    fs::create_dir_all(&home)?;
    crate::no_reparse(&home)?;
    let mut command = std::process::Command::new(executable);
    command.current_dir(&home).env("CODEX_HOME", &home).env("TEMP", &temp).env("TMP", &temp)
        .env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY");
    Ok(command)
}

pub fn cli_temp() -> io::Result<PathBuf> {
    let temp = crate::runtime_root().join("daily").join("cli-tmp");
    crate::no_reparse(&temp)?;
    fs::create_dir_all(&temp)?;
    crate::no_reparse(&temp)?;
    Ok(temp)
}

pub fn cli_version(executable: &Path) -> Option<String> {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let mut child = cli_command(executable).ok()?.arg("--version").creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null()).stderr(Stdio::null()).stdout(Stdio::piped()).spawn().ok()?;
    let began = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if began.elapsed() < Duration::from_secs(3) => std::thread::sleep(Duration::from_millis(25)),
            _ => { let _ = child.kill(); let _ = child.wait(); return None; }
        }
    }
    let mut output = String::new();
    child.stdout.take()?.take(128).read_to_string(&mut output).ok()?;
    let version = output.trim().strip_prefix("codex-cli ")?;
    (!version.is_empty() && version.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-+.".contains(&byte)))
        .then(|| version.to_owned())
}

pub fn paste_link(window: isize) -> Result<String, String> {
    use windows_sys::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe {
        if GetForegroundWindow() as isize != window || OpenClipboard(crate::host::hwnd(window)) == 0 {
            return Err("clipboard-unavailable".into());
        }
        let clipboard = (|| {
            let handle = GetClipboardData(13);
            if handle.is_null() || !(106..=256).contains(&GlobalSize(handle)) { return None; }
            let ptr = GlobalLock(handle).cast::<u16>();
            if ptr.is_null() { return None; }
            let prefix = "codex://threads/".encode_utf16();
            let matches = prefix.enumerate().all(|(index, expected)| *ptr.add(index) == expected);
            let verified = if matches && *ptr.add(52) == 0 {
                String::from_utf16(std::slice::from_raw_parts(ptr, 52)).ok().and_then(|text| {
                    crate::collectors::parse_reference(&text).map(|id| format!("codex://threads/{id}"))
                })
            } else { None };
            GlobalUnlock(handle);
            verified
        })();
        CloseClipboard();
        clipboard.ok_or_else(|| "clipboard-has-no-codex-link".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_bar_breakpoints_and_hidden_preference() {
        assert_eq!(bar_style("complete", 1000, ""), "complete");
        assert_eq!(bar_style("complete", 999, ""), "compact");
        assert_eq!(bar_style("complete", 640, ""), "compact");
        assert_eq!(bar_style("complete", 639, ""), "entry");
        assert_eq!(bar_style("compact", 1200, ""), "compact");
        assert_eq!(bar_style("hidden", 1200, ""), "hidden");
    }

    #[test]
    fn preferences_merge_and_roundtrip() {
        let prefs = Preferences::default().merged(json!({"theme":"dark", "barMode":"hidden", "orbVisible":false, "quotaPeriod":"both", "locale":"zh-TW"})).unwrap();
        let again: Preferences = serde_json::from_value(serde_json::to_value(prefs).unwrap()).unwrap();
        assert_eq!(again.quota_period, "both");
        assert_eq!(again.theme, "dark");
        assert!(!again.orb_visible);
        assert!(again.merged(json!({"theme":"custom"})).is_err());
        assert!(again.merged(json!({"orbPosition":[-999,500]})).is_err());
        assert_eq!(again.merged(json!({"barOffset":[-180,4]})).unwrap().bar_offset, [-180,4]);
        assert!(again.merged(json!({"barOffset":[0,5]})).is_err());
    }

    #[test]
    fn caption_controls_clamp_offsets_and_reduce_only_when_needed() {
        let band = Frame { left: 420, top: 109, right: 1000, bottom: 144 };
        let (mode, left) = title_bar("complete", 1450, band, 120, [-360, -4], &[], "").unwrap();
        let (_, right) = title_bar("complete", 1450, band, 120, [360, 4], &[], "").unwrap();
        assert_eq!(mode, "complete");
        assert_eq!(left.left, band.left);
        assert_eq!(left.top, band.top);
        assert_eq!(right.right, band.right);
        assert_eq!(right.bottom, band.bottom);
        assert_eq!(title_bar("complete", 1450, Frame { left: 720, ..band }, 120, [0,0], &[], "").unwrap().0, "compact");
        assert_eq!(title_bar("complete", 1450, Frame { left: 900, ..band }, 120, [0,0], &[], "").unwrap().0, "entry");
        assert!(title_bar("complete", 1450, Frame { left: 980, ..band }, 120, [0,0], &[], "").is_none());
        assert!(title_bar("hidden", 1450, band, 120, [0,0], &[], "").is_none());
    }

    #[test]
    fn caption_uses_adjacent_gap_when_a_topmost_badge_covers_the_anchor() {
        let band = Frame { left: 1290, top: 129, right: 2140, bottom: 164 };
        let badge = Frame { left: 1980, top: 125, right: 2120, bottom: 162 };
        let not_on_caption = Frame { left: 1400, top: 165, right: 1980, bottom: 230 };
        let (mode, shifted) = title_bar("complete", 1450, band, 120, [0,0], &[badge,not_on_caption], "").unwrap();
        assert_eq!(mode, "complete");
        assert_eq!(shifted.right, badge.left - dip(5,120));
        assert_eq!(shifted.height(), dip(24,120));
        assert!(shifted.intersect(badge).is_none());
        assert_eq!(title_bar("complete", 1450, Frame { left: 1700, ..band }, 120, [0,0], &[badge], "").unwrap().0, "compact");
        assert!(title_bar("complete", 1450, band, 120, [0,0], &[band], "").is_none());
    }

    #[test]
    fn caption_hysteresis_preserves_variant_without_letting_it_overlap() {
        let band = Frame { left: 50, top: 0, right: 720, bottom: 28 };
        let mode = |width, band, previous| title_bar("complete", width, band, 96, [0,0], &[], previous).unwrap().0;
        assert_eq!(mode(992, band, "complete"), "complete");
        assert_eq!(mode(1008, band, "compact"), "compact");
        assert_eq!(mode(1020, band, "compact"), "complete");
        assert_eq!(mode(632, band, "compact"), "compact");
        assert_eq!(mode(644, band, "entry"), "entry");
        assert_eq!(mode(660, band, "entry"), "compact");
        assert_eq!(mode(1100, Frame { right: 386, ..band }, "complete"), "compact");
        assert_eq!(mode(1100, Frame { right: 397, ..band }, "compact"), "compact");
        assert_eq!(mode(1100, Frame { right: 408, ..band }, "compact"), "complete");
    }

    #[test]
    fn interrupted_caption_refresh_keeps_the_last_verified_space_until_contradicted() {
        let known = Frame { left: 1140, top: 129, right: 2117, bottom: 164 };
        let partial = Frame { left: 1800, ..known };
        assert_eq!(prefer_verified_caption(Some(known), Some(partial), true, false), (Some(known), false));
        assert_eq!(prefer_verified_caption(Some(known), None, true, false), (Some(known), false));
        assert_eq!(prefer_verified_caption(Some(known), Some(partial), true, true), (Some(partial), true));
        assert_eq!(prefer_verified_caption(Some(known), Some(partial), false, false), (Some(partial), true));
    }
}
