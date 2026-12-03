use super::{activity, parse_reference, platform, FileRevision};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const PASS_BYTES: usize = 128 * 1024;
const MAX_LINE: usize = 32 * 1024;
const MAX_THREADS: usize = 16_384;
const IDLE_EXPIRY: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
struct Row {
    id: String,
    thread_name: String,
    updated_at: Option<String>,
}

struct Name {
    title: String,
    stamp: Option<String>,
    disputed_title: Option<String>,
}

#[derive(Default)]
struct Builder {
    offset: u64,
    names: HashMap<String, Name>,
}

impl Builder {
    fn add(&mut self, line: &[u8]) -> Option<()> {
        let row: Row = serde_json::from_slice(line).ok()?;
        let id = parse_reference(&row.id)?;
        if row.id.len() != id.len() {
            return None;
        }
        let title = row.thread_name.trim();
        let mut stamp = row.updated_at;
        if let Some(value) = &mut stamp {
            if value.ends_with("+00:00") {
                value.truncate(value.len() - 6);
                value.push('Z');
            }
            activity::unix_seconds(value)?;
        }
        if let Some(previous) = self.names.get_mut(&id) {
            if stamp.is_some()
                && previous.stamp.is_some()
                && activity::compare_at(stamp.as_deref(), previous.stamp.as_deref()).is_lt()
            {
                // File order and update time disagree on the latest name.
                previous.disputed_title = (title != previous.title).then(|| title.to_owned());
                return Some(());
            }
        } else if self.names.len() >= MAX_THREADS {
            return None;
        }
        self.names.insert(
            id,
            Name {
                title: title.to_owned(),
                stamp,
                disputed_title: None,
            },
        );
        Some(())
    }

    fn advance(&mut self, file: &mut File, len: u64) -> io::Result<bool> {
        let remaining = len.saturating_sub(self.offset);
        let mut bytes = vec![0; remaining.min(PASS_BYTES as u64) as usize];
        file.seek(SeekFrom::Start(self.offset))?;
        file.read_exact(&mut bytes)?;
        let started = Instant::now();
        for (i, line) in bytes.split_inclusive(|&c| c == b'\n').enumerate() {
            if line.len() > MAX_LINE {
                return Err(platform::invalid("session index row limit"));
            }
            if !line.ends_with(b"\n") {
                if remaining <= PASS_BYTES as u64 {
                    return Err(platform::invalid("unfinished session index row"));
                }
                break;
            }
            self.add(line)
                .ok_or_else(|| platform::invalid("invalid session index row"))?;
            self.offset += line.len() as u64;
            if i % 32 == 31 && started.elapsed() >= Duration::from_millis(10) {
                break;
            }
        }
        Ok(self.offset == len)
    }

    fn finish(&mut self) -> State {
        let mut unique = HashMap::new();
        for (id, name) in self.names.drain() {
            if let Some(other) = name.disputed_title {
                unique.insert(other, None);
                unique.insert(name.title, None);
                continue;
            }
            if !name.title.is_empty() {
                unique
                    .entry(name.title)
                    .and_modify(|candidate| *candidate = None)
                    .or_insert(Some(id));
            }
        }
        State::Ready(unique)
    }
}

enum State {
    Reading(Builder),
    Ready(HashMap<String, Option<String>>),
    Invalid,
}

pub(crate) struct SessionTitles {
    root: PathBuf,
    cache: Option<(FileRevision, State)>,
    last_use: Instant,
}

impl SessionTitles {
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            cache: None,
            last_use: Instant::now(),
        }
    }

    pub(crate) fn clear(&mut self) {
        self.cache = None;
    }

    pub(crate) fn lookup(&mut self, title: &str) -> Option<String> {
        let title = title.trim();
        if title.is_empty() || title.len() > MAX_LINE {
            return None;
        }
        if self.last_use.elapsed() >= IDLE_EXPIRY {
            self.clear()
        }
        self.last_use = Instant::now();
        match self.read_unique(title) {
            Ok(result) => result,
            Err(_) => {
                self.clear();
                None
            }
        }
    }

    fn read_unique(&mut self, title: &str) -> io::Result<Option<String>> {
        let path = platform::canonical_root(&self.root)?.join("session_index.jsonl");
        let mut file = platform::open_read(&path)?;
        let generation = FileRevision::from_file(&file)?;
        if generation.len > MAX_BYTES { return Err(platform::invalid("session index size limit")); }
        if self
            .cache
            .as_ref()
            .is_none_or(|(previous, _)| previous != &generation)
        {
            // A growing file may also have had its older rows rewritten in place.
            self.cache = Some((generation, State::Reading(Builder::default())));
        }
        let (generation, state) = self
            .cache
            .as_mut()
            .expect("session index generation installed");
        if let State::Reading(reader) = state {
            match reader.advance(&mut file, generation.len) {
                Ok(false) => return Ok(None),
                Ok(true) => *state = reader.finish(),
                Err(error) if error.kind() == io::ErrorKind::InvalidData => *state = State::Invalid,
                Err(error) => return Err(error),
            }
            // Check the name again: a producer may atomically replace the file during parsing.
            if FileRevision::from_file(&platform::open_read(&path)?)? != *generation {
                return Err(platform::invalid("session index changed during read"));
            }
        }
        Ok(match state {
            State::Ready(unique) => unique.get(title).and_then(Clone::clone),
            _ => None,
        })
    }
}

#[cfg(test)]
#[path = "../dev_paths.rs"]
mod dev_paths;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        path::PathBuf,
    };

    const A: &str = "11111111-1111-4111-8111-111111111111";
    const B: &str = "22222222-2222-4222-8222-222222222222";
    const T1: &str = "2026-01-10T00:00:00.1Z";
    const T2: &str = "2026-01-10T00:00:00.25Z";

    struct Directory(PathBuf);
    impl Directory {
        fn new(case: &str) -> Self {
            let base = dev_paths::development_runtime_root()
                .unwrap()
                .join("collectors");
            dev_paths::no_reparse(&base).unwrap();
            fs::create_dir_all(&base).unwrap();
            let root = base.join(format!(
                "titles-{}-{}-{case}",
                std::process::id(),
                super::super::unix_millis()
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
        fn index(&self) -> PathBuf {
            self.0.join("session_index.jsonl")
        }
        fn append(&self, text: &str) {
            OpenOptions::new()
                .append(true)
                .open(self.index())
                .unwrap()
                .write_all(text.as_bytes())
                .unwrap();
        }
    }
    impl Drop for Directory {
        fn drop(&mut self) {
            let base = dev_paths::development_runtime_root()
                .unwrap()
                .join("collectors");
            let actual = super::super::platform::canonical_root(&self.0).unwrap();
            assert_eq!(actual.parent(), Some(base.as_path()));
            fs::remove_dir_all(actual).unwrap();
        }
    }
    fn row(id: &str, title: &str, updated_at: &str) -> String {
        format!(
            "{}\n",
            json!({"id":id, "thread_name":title, "updated_at":updated_at})
        )
    }

    #[test]
    fn exact_names_renames_and_collisions() {
        let dir = Directory::new("rename");
        let mut titles = SessionTitles::new(&dir.0);
        assert_eq!(titles.lookup("Case  測試"), None);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
        let data = row(A, "Case  測試", T1);
        fs::write(dir.index(), &data).unwrap();
        assert_eq!(titles.lookup("  Case  測試 "), Some(A.into()));
        assert_eq!(titles.lookup("Case 測試"), None);
        assert_eq!(titles.lookup("case  測試"), None);
        assert_eq!(titles.lookup("Case"), None);
        assert_eq!(fs::read_to_string(dir.index()).unwrap(), data);
        dir.append(&row(B, "Case  測試", T1));
        assert_eq!(titles.lookup("Case  測試"), None);
        dir.append(&row(A, "Renamed", T2));
        assert_eq!(titles.lookup("Case  測試"), Some(B.into()));
        assert_eq!(titles.lookup("Renamed"), Some(A.into()));
        fs::remove_file(dir.index()).unwrap();
        assert_eq!(titles.lookup("Renamed"), None);
    }

    #[test]
    fn revalidates_replacements_partial_lines_and_malformed_rows() {
        let dir = Directory::new("rewrite");
        let data = row(A, "Alpha", T1);
        fs::write(dir.index(), &data).unwrap();
        let mut titles = SessionTitles::new(&dir.0);
        assert_eq!(titles.lookup("Alpha"), Some(A.into()));
        let replacement = dir.0.join("synthetic-replacement");
        let modified = fs::metadata(dir.index()).unwrap().modified().unwrap();
        fs::write(&replacement, row(B, "Bravo", T1)).unwrap();
        fs::File::options()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        fs::rename(&replacement, dir.index()).unwrap();
        assert_eq!(titles.lookup("Alpha"), None);
        assert_eq!(titles.lookup("Bravo"), Some(B.into()));
        fs::write(dir.index(), &data).unwrap();
        assert_eq!(titles.lookup("Alpha"), Some(A.into()));
        let rename = row(A, "Later", T2);
        dir.append(rename.trim_end());
        assert_eq!(titles.lookup("Alpha"), None);
        assert_eq!(titles.lookup("Later"), None);
        dir.append("\n");
        assert_eq!(titles.lookup("Later"), Some(A.into()));
        dir.append("{invalid}\n");
        assert_eq!(titles.lookup("Later"), None);
        fs::write(dir.index(), row(A, "Fixed", T1)).unwrap();
        assert_eq!(titles.lookup("Fixed"), Some(A.into()));
        let shadow = dir.0.join("synthetic-hardlink");
        fs::hard_link(dir.index(), shadow).unwrap();
        assert_eq!(titles.lookup("Fixed"), None);
    }

    #[test]
    fn waits_for_complete_generation_and_rejects_invalid_identity_or_time() {
        let dir = Directory::new("complete");
        let first = row(A, "Duplicate", T1);
        let repeats = PASS_BYTES / first.len() + 33;
        let mut data = first.repeat(repeats);
        data += &row(B, "Duplicate", T2);
        fs::write(dir.index(), &data).unwrap();
        let mut titles = SessionTitles::new(&dir.0);
        assert_eq!(titles.lookup("Duplicate"), None);
        assert!(matches!(titles.cache, Some((_, State::Reading(_)))));
        for _ in 0..64 {
            assert_eq!(titles.lookup("Duplicate"), None);
            if matches!(titles.cache, Some((_, State::Ready(_)))) {
                break;
            }
        }
        assert!(matches!(titles.cache, Some((_, State::Ready(_)))));
        titles.clear();
        assert!(titles.cache.is_none());
        for extra in [
            row("invalid-id", "Other", T1),
            row(&format!("codex://threads/{A}"), "Other", T1),
            row(B, "Other", "2026-02-30T01:00:00Z"),
            row(B, &"z".repeat(MAX_LINE), T1),
        ] {
            fs::write(dir.index(), first.clone() + &extra).unwrap();
            assert_eq!(titles.lookup("Duplicate"), None);
        }
    }

    #[test]
    fn withholds_disputed_out_of_order_rename_until_resolved() {
        let dir = Directory::new("ordering");
        fs::write(dir.index(), row(A, "Current", T2) + &row(A, "Earlier", T1) + &row(B, "Unaffected", T1)).unwrap();
        let mut titles = SessionTitles::new(&dir.0);
        assert_eq!(titles.lookup("Earlier"), None);
        assert_eq!(titles.lookup("Current"), None);
        assert_eq!(titles.lookup("Unaffected"), Some(B.into()));
        dir.append(&row(B, "Earlier", T2));
        assert_eq!(titles.lookup("Earlier"), None);
        dir.append(&row(A, "Confirmed", "2026-01-10T00:00:00.30+00:00"));
        assert_eq!(titles.lookup("Confirmed"), Some(A.into()));
        assert_eq!(titles.lookup("Current"), None);
        assert_eq!(titles.lookup("Earlier"), Some(B.into()));
    }
}
