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

pub fn caption_area(frame: Frame, usable: Frame, dpi: u32) -> Option<Frame> {
    let top = frame.top + dip(7, dpi);
    let bottom = frame.top + dip(35, dpi);
    let margin = dip(8, dpi);
    (top >= usable.top && bottom <= usable.bottom && usable.width() > 2 * margin).then_some(Frame {
        left: usable.left + margin, right: usable.right - margin, top, bottom,
    })
}

fn rail_vertical(band: Frame, dpi: u32, offset: i32) -> (i32, i32) {
    let height = dip(24,dpi).min(band.height());
    let top = (band.top + (band.height() - height)/2 + dip(offset,dpi)).clamp(band.top, band.bottom - height);
    (top, height)
}

pub fn caption_gaps(band: Frame, dpi: u32, offset: i32, occluders: &[Frame]) -> Vec<(i32, i32)> {
    let (top,height) = rail_vertical(band, dpi, offset);
    let clearance = dip(5, dpi);
    let mut gaps = vec![(band.left, band.right)];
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
    gaps
}

pub struct CaptionResult {
    pub band: Option<Frame>,
    pub observed: bool,
    pub resume: bool,
}

// Columns are relative to the host and survive a single six-second survey.
// Unknown columns and native controls both split a usable run.
#[derive(Default)]
pub struct CaptionSurvey {
    columns: Vec<Option<bool>>,
}

impl CaptionSurvey {
    pub fn measure(&mut self, window: isize, area: Frame, dpi: u32, gaps: &[(i32,i32)], known: Option<Frame>, desired: i32) -> CaptionResult {
        use std::time::{Duration, Instant};
        use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HTCAPTION, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_NCHITTEST};

        let start = Instant::now();
        self.scan(area, dpi, gaps, known, desired, |x, y| {
            if start.elapsed() >= Duration::from_millis(62) { return None; }
            let packed = usize::from(x as u16) | (usize::from(y as u16) << 16);
            let mut result = 0usize;
            let answered = unsafe { SendMessageTimeoutW(hwnd(window), WM_NCHITTEST, 0, packed as isize,
                SMTO_ABORTIFHUNG | SMTO_BLOCK, 8, &mut result) };
            (answered != 0).then_some(result == HTCAPTION as usize)
        })
    }

    fn scan(&mut self, area: Frame, dpi: u32, gaps: &[(i32,i32)], known: Option<Frame>, desired: i32, mut hit: impl FnMut(i32, i32) -> Option<bool>) -> CaptionResult {
        let step = dip(6, dpi).max(1);
        self.columns.resize((area.width() / step + 1) as usize, None);
        let raw_top = area.top - dip(7, dpi);
        let rows = [area.top, raw_top + dip(14,dpi), raw_top + dip(21,dpi), raw_top + dip(28,dpi), area.bottom - 1];
        let mut ordered = gaps.to_vec();
        // Search right-hand gaps first among those large enough for the requested rail.
        ordered.sort_by_key(|&(left,right)| (right - left < desired + 2 * step, std::cmp::Reverse(right)));
        let known = known.and_then(|band| gaps.iter().filter_map(|&(left,right)| {
            band.intersect(Frame {left, right, ..area})
        }).max_by_key(|gap| gap.width()));
        // Recheck the last usable anchor first. If the deadline interrupts the outer
        // sweep, these columns still make progress toward replacing the old evidence.
        let warmup = known.filter(|band| band.width() >= desired).map(|band| {
            ((band.left - 2 * step).max(area.left), (band.right + 2 * step).min(area.right))
        });
        let mut interrupted = false;
        let mut progressed = false;
        let mut best = None;
        let mut contradicted = false;
        for (warming, (left,right)) in warmup.into_iter().map(|gap| (true,gap))
            .chain(ordered.into_iter().map(|gap| (false,gap))) {
            let mut run_right = None;
            let first = (area.right - right + step - 1) / step;
            let last = (area.right - left) / step;
            for index in first..=last {
                let x = area.right - index * step;
                let column = &mut self.columns[index as usize];
                if column.is_none() && !interrupted {
                    let mut clear = Some(true);
                    for y in rows {
                        match hit(x, y) {
                            Some(true) => (),
                            Some(false) => { clear = Some(false); break; }
                            None => { interrupted = true; clear = None; break; }
                        }
                    }
                    progressed |= clear.is_some();
                    *column = clear;
                }
                if *column == Some(true) {
                    let right = *run_right.get_or_insert(x);
                    let candidate = Frame { left: x + step, right: right - step, ..area };
                    if warming {
                        if known.is_some_and(|band| candidate.left <= band.left && band.right <= candidate.right) {
                            return CaptionResult { band: known, observed: true, resume: false };
                        }
                        continue;
                    }
                    if candidate.width() > 0 && best.is_none_or(|old: Frame| candidate.width() > old.width()) {
                        best = Some(candidate);
                        if candidate.width() >= dip(718,dpi) { break; }
                    }
                } else {
                    contradicted |= *column == Some(false) && known.is_some_and(|band| x >= band.left && x < band.right);
                    run_right = None;
                }
            }
            if !warming && best.is_some_and(|band| band.width() >= desired) { break; }
        }

        // Compare space that is still usable beside today's overlays. A wide cached
        // title band may now contain a badge that splits it into two narrow pieces.
        let (band, observed) = prefer_verified_caption(known, best, interrupted, contradicted);
        CaptionResult { band, observed, resume: interrupted && progressed }
    }
}

fn prefer_verified_caption(known: Option<Frame>, observed: Option<Frame>, interrupted: bool, contradicted: bool) -> (Option<Frame>, bool) {
    let retained = known.filter(|last| interrupted && !contradicted && observed.is_none_or(|band| band.width() < last.width()));
    (retained.or(observed), retained.is_none())
}

fn bar_candidates(variant: &str) -> &'static [(&'static str, i32)] {
    match variant {
        "complete" => &[("complete",338),("compact",218),("entry",42)][..],
        "compact" => &[("compact",218),("entry",42)],
        "entry" => &[("entry",42)],
        _ => &[],
    }
}

fn min_bar_gap(variant: &str, span: i32, previous: &str, dpi: u32) -> i32 {
    let rank = |name: &str| match name { "complete" => 3, "compact" => 2, "entry" => 1, _ => 0 };
    dip(span, dpi) + if rank(previous) != 0 && rank(variant) > rank(previous) { dip(BAR_HYSTERESIS, dpi) } else { 0 }
}

pub fn preferred_rail(preference: &str, usable_dip: i32, previous: &str, dpi: u32) -> (&'static str, i32) {
    let variant = bar_style(preference, usable_dip, previous);
    (variant, bar_candidates(variant).first().map_or(0, |&(_,span)| min_bar_gap(variant, span, previous, dpi)))
}

pub fn title_bar(preference: &str, usable_dip: i32, band: Frame, dpi: u32, offsets: [i32; 2], occluders: &[Frame], previous: &str) -> Option<(&'static str, Frame)> {
    let candidates = bar_candidates(bar_style(preference, usable_dip, previous));
    let (top,height) = rail_vertical(band, dpi, offsets[1]);
    if height <= 0 { return None; }
    let gaps = caption_gaps(band, dpi, offsets[1], occluders);
    for &(variant, span) in candidates {
        let width = dip(span, dpi);
        // Shrink immediately when measured safe space is lost. Expand only
        // with spare room so tiny changes at a caption edge do not flash.
        let min_gap = min_bar_gap(variant, span, previous, dpi);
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
    fn caption_probe_finds_full_rail_beside_a_changing_badge() {
        for dpi in [96, 120, 144] {
            let px = |value| dip(value, dpi);
            let host = Frame { left: 0, top: 0, right: px(1500), bottom: px(800) };
            let mut previous = "complete";
            let mut survey = CaptionSurvey::default();
            for badge_right in [850, 1090, 850] {
                let badge = Frame { left: px(720), top: 0, right: px(badge_right), bottom: px(40) };
                let area = caption_area(host,host,dpi).unwrap();
                let gaps = caption_gaps(area,dpi,0,&[badge]);
                let result = survey.scan(area, dpi, &gaps, None, px(338),
                    |x,_| Some((px(100)..px(1300)).contains(&x)));
                let (mode, rail) = title_bar("complete", 1500, result.band.unwrap(), dpi, [0,0], &[badge], previous).unwrap();
                assert_eq!(mode, "complete", "dpi={dpi}, badge_right={badge_right}");
                assert!(rail.intersect(badge).is_none());
                assert!(rail.left >= px(100) && rail.right < px(1300));
                previous = mode;
            }
        }
    }

    #[test]
    fn caption_checks_both_sides_of_native_controls_as_an_overlay_reappears() {
        let host = Frame { left: 0, top: 0, right: 1350, bottom: 800 };
        let area = caption_area(host, host, 96).unwrap();
        let badge = Frame { left: 805, top: 0, right: 1035, bottom: 40 };
        let mut known = None;
        let mut stable = None;
        for covers in [&[badge][..], &[], &[badge]] {
            let mut survey = CaptionSurvey::default();
            let gaps = caption_gaps(area,96,0,covers);
            let measured = survey.scan(area,96,&gaps,known,338, |x,_|
                Some((120..540).contains(&x) || (720..1170).contains(&x)));
            let band = measured.band.unwrap();
            let (mode,rail) = title_bar("complete",1350,band,96,[0,0],covers,"complete").unwrap();
            assert_eq!(mode, "complete");
            assert!((rail.left >= 120 && rail.right <= 540) || (rail.left >= 720 && rail.right <= 1170));
            if !covers.is_empty() { assert!(rail.right <= 540); }
            if let Some(anchor) = stable { assert_eq!(rail, anchor, "refresh while the badge briefly disappears"); }
            stable = Some(rail);
            known = Some(band);
        }
    }

    #[test]
    fn slow_caption_refresh_progresses_and_rejects_new_native_controls() {
        let host = Frame { left: -1702, top: -200, right: -97, bottom: 700 };
        let area = caption_area(host,host,120).unwrap();
        let badge = Frame { left: -420, right: -280, top: -200, bottom: -155 };
        let gaps = caption_gaps(area,120,0,&[badge]);
        let mut survey = CaptionSurvey::default();
        let mut known = None;
        let desired = dip(338,120);
        let mut completed = false;
        for _ in 0..20 {
            let mut budget = 78;
            let measured = survey.scan(area,120,&gaps,known,desired,|x,_| {
                budget -= 1;
                (budget >= 0).then_some((-1291..-283).contains(&x))
            });
            known = measured.band;
            if !measured.resume { completed = true; break; }
        }
        assert!(completed, "a time-limited survey must advance across successive polls");
        let old = known.unwrap();
        let (mode,rail) = title_bar("complete",1284,old,120,[0,0],&[badge],"complete").unwrap();
        assert_eq!(mode, "complete");
        assert!(rail.right <= badge.left - dip(5,120));

        let mut fresh = CaptionSurvey::default();
        let mut calls = 0;
        let partial = fresh.scan(area,120,&gaps,Some(old),desired,|x,_| {
            calls += 1;
            if calls == 1 { assert!(x <= old.right + 2 * dip(6,120)); }
            (calls <= 70).then_some(true)
        });
        assert_eq!(partial.band, Some(old));
        assert!(!partial.observed && partial.resume);
        let hung = fresh.scan(area,120,&gaps,Some(old),desired,|_,_| None);
        assert!(!hung.resume && !hung.observed);

        let native_left = old.right - 36;
        let mut changed = CaptionSurvey::default();
        let next = changed.scan(area,120,&gaps,Some(old),desired,
            |x,_| Some((-1291..native_left).contains(&x)));
        let (mode,moved) = title_bar("complete",1284,next.band.unwrap(),120,[0,0],&[badge],"complete").unwrap();
        assert_eq!(mode, "complete");
        assert!(moved.right <= native_left);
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
