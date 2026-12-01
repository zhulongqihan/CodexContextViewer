use serde_json::{json, Value};
use std::{fs, io::Write, sync::{Mutex, OnceLock}};

static SETTINGS: OnceLock<Mutex<Value>> = OnceLock::new();

fn settings_file() -> std::path::PathBuf { crate::runtime_root().join("daily").join("analytics-preferences.json") }

fn color(value: &Value) -> bool {
    value.as_str().is_some_and(|value| value.len() == 7 && value.starts_with('#') && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit))
}

fn iso_day(value: &Value) -> bool {
    value.as_str().is_some_and(|value| value.len() == 10 && crate::collectors::unix_seconds(&format!("{value}T00:00:00Z")).is_some())
}

fn one_of(entry: &Value, values: &[&str]) -> bool { entry.as_str().is_some_and(|value| values.contains(&value)) }

fn speed_default(value: &Value) -> bool {
    value.as_object().is_some_and(|data| data.keys().all(|key| matches!(key.as_str(), "period"|"metric"|"aggregation"|"source"|"begin"|"end")))
        && one_of(&value["period"], &["today","3d","5d","7d","30d","all","custom"])
        && one_of(&value["metric"], &["speed","first","duration"])
        && one_of(&value["aggregation"], &["median","mean","efficiency"])
        && one_of(&value["source"], &["all","desktop","cli"])
        && (value["period"] != "custom" || iso_day(&value["begin"]) && iso_day(&value["end"]) && value["begin"].as_str() <= value["end"].as_str())
}

fn subscription(value: &Value) -> bool {
    value.is_null() || (value.as_object().is_some_and(|data| data.keys().all(|key| matches!(key.as_str(), "method"|"region"|"currency"|"amount"|"cycle"|"expiry"|"note")))
        && one_of(&value["method"], &["direct","store","organization","other"])
        && one_of(&value["cycle"], &["month","year","once"])
        && value["currency"].as_str().is_some_and(|value| value.len() == 3 && value.bytes().all(|byte| byte.is_ascii_uppercase()))
        && value["amount"].as_f64().is_some_and(|amount| amount.is_finite() && (0.0..=1_000_000.0).contains(&amount))
        && value["region"].as_str().is_some_and(|text| text.chars().count() <= 40 && !text.chars().any(char::is_control))
        && value["note"].as_str().is_some_and(|text| text.chars().count() <= 200 && !text.chars().any(char::is_control))
        && (value["expiry"] == "" || iso_day(&value["expiry"])))
}

fn valid(value: &Value) -> bool {
    let Some(fields) = value.as_object() else { return false; };
    fields.iter().all(|(key, data)| match key.as_str() {
        "speedDefault" => data.is_null() || speed_default(data),
        "palette" => data.as_array().is_some_and(|colors| colors.len() == 5 && colors.iter().all(color)),
        "subscription" => subscription(data),
        "accountAliases" => data.as_object().is_some_and(|aliases| aliases.len() <= 64 && aliases.iter().all(|(key,value)| {
            !key.is_empty() && key.len() <= 64 && key.bytes().all(|ch| ch.is_ascii_alphanumeric() || b":-_".contains(&ch))
                && value.as_str().is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 32 && !name.chars().any(char::is_control))
        })),
        _ => false,
    })
}

fn load() -> Value {
    let path = settings_file();
    if crate::no_reparse(&path).is_err() || !fs::metadata(&path).is_ok_and(|file| file.is_file() && file.len() <= 16_384) { return json!({}); }
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).filter(valid).unwrap_or_else(|| json!({}))
}

pub fn read() -> Value {
    SETTINGS.get_or_init(|| Mutex::new(load())).lock().map_or_else(|_| json!({}), |current| current.clone())
}

pub fn write(patch: &Value) -> Result<Value, String> {
    if !valid(patch) { return Err("invalid-analytics-settings".into()); }
    let mut current = SETTINGS.get_or_init(|| Mutex::new(load())).lock().map_err(|_| "analytics-settings-unavailable")?;
    let mut next = current.clone();
    next.as_object_mut().ok_or("invalid-analytics-settings")?.extend(patch.as_object().expect("validated settings").clone());
    let path = settings_file();
    let swap = path.with_extension(format!("{}.tmp", std::process::id()));
    crate::no_reparse(&path).and_then(|_| crate::no_reparse(&swap)).map_err(|_| "analytics-settings-path")?;
    let bytes = serde_json::to_vec_pretty(&next).map_err(|_| "analytics-settings-serialize")?;
    fs::write(&swap, bytes).map_err(|_| "analytics-settings-write")?;
    if fs::rename(&swap, &path).is_err() { let _ = fs::remove_file(&swap); return Err("analytics-settings-write".into()); }
    *current = next.clone();
    Ok(next)
}

pub fn export(csv: &str) -> Result<Value, String> {
    if csv.len() > 524_288 || !csv.starts_with("model,") || !csv.contains('\n') || csv.contains('\0') { return Err("invalid-speed-export".into()); }
    let folder = crate::runtime_root().join("exports");
    let path = folder.join(format!("speed-{}-{}.csv", crate::collectors::unix_millis(), std::process::id()));
    crate::no_reparse(&path).and_then(|_| fs::create_dir_all(&folder)).map_err(|_| "analytics-export-path")?;
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
        file.write_all(b"\xef\xbb\xbf")?;
        file.write_all(csv.as_bytes())
    })();
    result.map_err(|_| "analytics-export-write")?;
    Ok(json!({"path":path}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preferences_are_scoped_and_zero_paid_amount_survives() {
        assert!(valid(&json!({"palette":["#123456","#112222","#fFf000","#112233","#222222"],
            "subscription":{"method":"direct","currency":"CNY","amount":0,"cycle":"year","region":"CN","expiry":"","note":""}})));
        assert!(!valid(&json!({"palette":["red","blue","green","yellow","orange"]})));
        assert!(!valid(&json!({"downloadDirectory":"C:/"})));
    }
}
