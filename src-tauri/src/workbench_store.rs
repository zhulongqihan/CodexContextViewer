use serde_json::Value;
use std::{fs, path::{Path,PathBuf}};

const MODULES: [&str; 12] = [
    "overview", "usage", "efficiency", "trend", "anatomy", "trace", "changes", "files",
    "commands", "agents", "technical", "request-cost",
];
const BUILTINS: [&str; 5] = ["overview", "compact", "debug", "speed-cost", "collaboration"];
const MAX_BYTES: u64 = 96 * 1024;

fn layout_path() -> PathBuf {
    crate::runtime_root().join("daily").join("workbench-layout.json")
}

fn valid_layout_order(value: &Value) -> bool {
    let Some(entries) = value.as_array().filter(|entries| entries.len() == MODULES.len()) else { return false; };
    let mut seen = std::collections::HashSet::new();
    entries.iter().all(|entry| {
        entry.as_object().is_some_and(|row| row.len() == 3)
            && entry["id"].as_str().is_some_and(|id| MODULES.contains(&id) && seen.insert(id))
            && entry["visible"].is_boolean() && entry["span"].as_u64().is_some_and(|span| (1..=3).contains(&span))
    })
}

fn layout_id(id: &str) -> bool {
    id.strip_prefix("p-").is_some_and(|suffix| suffix.len() == 36
        && suffix.bytes().enumerate().all(|(index, byte)| if [8,13,18,23].contains(&index) { byte == b'-' } else { byte.is_ascii_hexdigit() }))
}

fn validate_layout(value: &Value) -> bool {
    if value.as_object().is_none_or(|root| root.len() != 3) || !valid_layout_order(&value["order"]) {
        return false;
    }
    let Some(active) = value["active"].as_str() else { return false; };
    let Some(personal) = value["personal"].as_array().filter(|personal| personal.len() <= 16) else { return false; };
    let mut ids = std::collections::HashSet::new();
    let valid = personal.iter().all(|preset| {
        preset.as_object().is_some_and(|p| p.len() == 3)
            && preset["id"].as_str().is_some_and(|id| layout_id(id) && ids.insert(id))
            && preset["name"].as_str().is_some_and(|name| !name.trim().is_empty()
                && name.chars().count() <= 36 && name.chars().all(|c| !c.is_control()))
            && valid_layout_order(&preset["order"])
    });
    valid && (BUILTINS.contains(&active) || ids.contains(active))
}

pub fn load_layout() -> Value {
    load_layout_at(&layout_path())
}

fn load_layout_at(path: &Path) -> Value {
    if crate::no_reparse(path).is_err() || !fs::metadata(path).is_ok_and(|item| item.is_file() && item.len() < MAX_BYTES) {
        return Value::Null;
    }
    fs::read(path).ok().and_then(|value| serde_json::from_slice::<Value>(&value).ok())
        .filter(validate_layout).unwrap_or(Value::Null)
}

pub fn save_layout(value: &Value) -> Result<Value, String> {
    save_layout_at(&layout_path(),value)
}

fn save_layout_at(path: &Path, value: &Value) -> Result<Value, String> {
    if !validate_layout(value) { return Err("layout-invalid".into()); }
    let parent = path.parent().ok_or("layout-path")?;
    let staging = parent.join(format!("workbench-layout-{}.tmp",std::process::id()));
    let result = (|| -> std::io::Result<()> {
        crate::no_reparse(path)?;
        crate::no_reparse(&staging)?;
        fs::create_dir_all(parent)?;
        fs::write(&staging, serde_json::to_vec_pretty(value)?)?;
        if let Err(error) = fs::rename(&staging, path) {
            let _ = fs::remove_file(&staging);
            return Err(error);
        }
        Ok(())
    })();
    result.map(|_| value.clone()).map_err(|_| "layout-save-failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_enforces_complete_order_personal_presence_and_span_bounds() {
        let order = MODULES.map(|id| serde_json::json!({"id":id,"visible":true,"span":1}));
        let mut layout = serde_json::json!({"active":"overview","order":order,"personal":[]});
        assert!(validate_layout(&layout));
        layout["order"][1]["id"] = serde_json::json!("overview");
        assert!(!validate_layout(&layout));
        layout["order"][1]["id"] = serde_json::json!("usage");
        layout["order"][1]["span"] = serde_json::json!(4);
        assert!(!validate_layout(&layout));
        layout["order"][1]["span"] = serde_json::json!(2);
        layout["active"] = serde_json::json!("p-11111111-1111-4111-8111-111111111111");
        assert!(!validate_layout(&layout));
        layout["personal"] = serde_json::json!([{"id":layout["active"],"name":"回归预设","order":order}]);
        assert!(validate_layout(&layout));
    }

    #[test]
    fn saved_layout_reloads_and_replaces_in_viewer_only_fixture() {
        let directory = crate::runtime_root().join("m1-build-tmp").join(format!("m3-layout-fixture-{}", std::process::id()));
        crate::no_reparse(&directory).unwrap();
        fs::create_dir(&directory).expect("isolated layout directory");
        let path = directory.join("layout.json");
        let order = MODULES.map(|id| serde_json::json!({"id":id,"visible":true,"span":1}));
        let mut state = serde_json::json!({"active":"overview","order":order,"personal":[]});
        assert!(load_layout_at(&path).is_null());
        assert_eq!(save_layout_at(&path,&state).unwrap(),state);
        assert_eq!(load_layout_at(&path),state);
        state["order"][11]["span"] = serde_json::json!(3);
        assert_eq!(save_layout_at(&path,&state).unwrap(),state);
        assert_eq!(load_layout_at(&path),state);
        fs::remove_file(path).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
