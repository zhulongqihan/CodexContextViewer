use super::{activity, SessionSnapshot};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};

const ROWS: usize = 360;
const COUNTERS: usize = 512;
const FILES: usize = 256;
const TRENDS: usize = 540;
const DAILY_EVENTS: usize = 4096;

#[derive(Clone, Debug, Default)]
pub(super) struct Workbench {
    trace: VecDeque<Trace>,
    trend: VecDeque<Point>,
    turns: BTreeMap<u64, Turn>,
    files: VecDeque<FileActivity>,
    file_names: BTreeSet<u64>,
    commands: VecDeque<Command>,
    agents: VecDeque<Agent>,
    attachments: VecDeque<Attachment>,
    categories: BTreeMap<&'static str, Category>,
    pub(super) tools: BTreeMap<String, u64>,
    pub(super) command_counts: BTreeMap<String, u64>,
    pub(super) skills: BTreeMap<String, u64>,
    pub(super) day_counts: BTreeMap<(String, &'static str, String), u64>,
    pub(super) day_counts_truncated: bool,
    turn_ids: BTreeMap<u64, u64>,
    active_turn: Option<u64>,
    next_turn: u64,
    tool_ids: BTreeSet<u64>,
    sequence: u64,
    attachment_count: u64,
    file_event_count: u64,
    tool_count: u64,
    command_count: u64,
    agent_count: u64,
    last_compaction: u64,
    truncated: bool,
    cli_version: Option<String>,
    last_effort: Option<&'static str>,
    last_mode: Option<&'static str>,
    pub(super) parent_thread: Option<String>,
    agent_label: Option<String>,
    recent_usage: Option<activity::TokenAmounts>,
    cumulative_usage: Option<activity::TokenAmounts>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Trace {
    sequence: u64,
    turn: u64,
    at: Option<String>,
    category: &'static str,
    label: String,
    bytes: Option<u64>,
    estimated_tokens: Option<u64>,
    status: &'static str,
    call_id: Option<String>,
    tool: Option<String>,
    duration_ms: Option<u64>,
    exit_code: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Point {
    step: u64,
    turn: u64,
    at: Option<String>,
    context_tokens: u64,
    context_window: Option<u64>,
    total_tokens: Option<u64>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    delta_tokens: Option<i64>,
    compaction: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Turn {
    turn: u64,
    at: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    duration_ms: Option<u64>,
    time_to_first_token_ms: Option<u64>,
    context_tokens: Option<u64>,
    total_tokens: Option<u64>,
    delta_tokens: Option<i64>,
    status: Option<&'static str>,
    commands: u64,
    files: u64,
    agents: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileActivity {
    kind: &'static str,
    name: String,
    path_id: String,
    label: String,
    turn: u64,
    at: Option<String>,
    tool: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Command {
    #[serde(skip)]
    key: Option<u64>,
    call_id: Option<String>,
    name: String,
    label: String,
    status: &'static str,
    turn: u64,
    at: Option<String>,
    started_at: Option<String>,
    duration_ms: Option<u64>,
    background: Option<bool>,
    exit_code: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    kind: &'static str,
    id: String,
    label: String,
    status: &'static str,
    turn: u64,
    at: Option<String>,
    relationship: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attachment {
    kind: &'static str,
    mime: Option<&'static str>,
    encoded_bytes: Option<u64>,
    bytes: Option<u64>,
    estimated_tokens: Option<u64>,
    turn: u64,
    at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Category {
    count: u64,
    bytes: Option<u64>,
    estimated_tokens: Option<u64>,
}

fn push<T>(rows: &mut VecDeque<T>, row: T, limit: usize) -> bool {
    let clipped = rows.len() >= limit;
    if clipped {
        rows.pop_front();
    }
    rows.push_back(row);
    clipped
}

fn add(map: &mut BTreeMap<String, u64>, label: &str) {
    if let Some(value) = map.get_mut(label) {
        *value += 1;
    } else if map.len() < COUNTERS {
        map.insert(label.to_owned(), 1);
    } else {
        *map.entry("other".into()).or_default() += 1;
    }
}

fn hash(value: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

fn name(value: &Value) -> Option<&str> {
    let text = activity::identifier(value)?;
    (text.len() <= 80 && !sensitive(text) && text.contains(|ch: char| ch.is_ascii_alphabetic()))
        .then_some(text)
}

fn sensitive(value: &str) -> bool {
    let v = value.to_ascii_lowercase();
    [
        "auth",
        "credential",
        "passwd",
        "password",
        "secret",
        "api_key",
        "api-key",
        "private_key",
        "sk-",
        "ghp_",
        "glpat-",
        "xox",
        "akia",
        "bearer",
        "eyj",
    ]
    .iter()
    .any(|cue| v.contains(cue))
        || v.starts_with('.')
        || v.chars().filter(|x| x.is_ascii_digit()).count() > 8
        || v.contains(['@', '=', '%', '$', '`'])
}

pub(super) fn filename(path: &str) -> Option<String> {
    let path = path.trim_matches(['\'', '"', '`', '(', ')', '[', ']', ',']);
    if path.len() > 1024 || path.contains(['\r', '\n', '\0']) {
        return None;
    }
    let last = path.rsplit(['/', '\\']).next()?.trim();
    if last.is_empty()
        || last.len() > 65
        || !last.contains('.')
        || sensitive(last)
        || last.chars().any(char::is_control)
    {
        return None;
    }
    let (stem, extension) = last.rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "rs" | "md"
            | "txt"
            | "html"
            | "css"
            | "js"
            | "mjs"
            | "cjs"
            | "jsx"
            | "ts"
            | "tsx"
            | "json"
            | "jsonl"
            | "toml"
            | "yaml"
            | "yml"
            | "ps1"
            | "sh"
            | "py"
            | "cs"
            | "cpp"
            | "c"
            | "h"
            | "hpp"
            | "sql"
            | "csv"
            | "xml"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "svg"
            | "gif"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
    ) {
        return None;
    }
    let looks_random = stem.len() >= 24
        && !stem.contains(['-', '_', ' '])
        && stem.is_ascii()
        && stem.bytes().all(|byte| byte.is_ascii_alphanumeric());
    (!looks_random).then(|| last.to_owned())
}

fn file_identity(path: &str, name: &str) -> (u64, String) {
    let path = path.trim_matches(['\'', '"', '`', '(', ')', '[', ']', ',']).trim();
    let path = path.replace('\\', "/");
    let parts: Vec<_> = path.split('/').filter(|part| !part.is_empty() && *part != ".").collect();
    let key = hash(parts.join("/"));
    // Only conventional folders are displayed. The key distinguishes any
    // records whose safe labels end up looking the same.
    let mut folders: Vec<_> = parts.iter().rev().skip(1).take(2).copied()
        .take_while(|part| matches!(*part, "src" | "tests" | "test" | "docs" | "lib" | "app" | "scripts" | "assets" | "fixtures" | "include")).collect();
    folders.reverse();
    folders.push(name);
    (key, folders.join("/"))
}

fn event_id(payload: &Value) -> Option<u64> {
    activity::identifier(&payload["call_id"])
        .or_else(|| activity::identifier(&payload["id"]))
        .map(hash)
}

fn call_ref(id: Option<u64>) -> Option<String> {
    id.map(|id| format!("call-{id:016x}"))
}

fn status(v: &Value) -> &'static str {
    match v.as_str() {
        Some("succeeded" | "success" | "completed" | "successful") => "succeeded",
        Some("failed" | "error" | "errored" | "declined") => "failed",
        Some("aborted" | "cancelled" | "interrupted") => "aborted",
        Some("running" | "inProgress" | "in_progress" | "pending") => "running",
        _ => "unknown",
    }
}

fn executable(value: &Value) -> (String, Option<&'static str>, String) {
    let text = value
        .as_str()
        .or_else(|| value.as_array()?.iter().rev().find_map(Value::as_str))
        .unwrap_or("");
    let safe = [
        "cargo",
        "codex",
        "cmake",
        "cmd",
        "curl",
        "docker",
        "dotnet",
        "find",
        "git",
        "grep",
        "make",
        "node",
        "npm",
        "npx",
        "pnpm",
        "pwsh",
        "powershell",
        "pytest",
        "python",
        "python3",
        "rg",
        "rustc",
        "sh",
        "bash",
        "cat",
        "sed",
        "type",
        "Get-Content",
        "Set-Content",
        "cp",
        "mv",
    ];
    let words: Vec<_> = text
        .split(|c: char| c.is_whitespace() || "&|;()'\"".contains(c))
        .filter(|s| !s.is_empty())
        .take(40)
        .collect();
    let known = |word: &str| {
        let word = word.rsplit(['/', '\\']).next().unwrap_or(word);
        let word = word.strip_suffix(".exe").or_else(|| word.strip_suffix(".EXE")).unwrap_or(word);
        safe.iter().find(|original| original.eq_ignore_ascii_case(word)).copied()
    };
    let operation = words.first().and_then(|word| known(word)).map(|binary| {
        if matches!(binary, "pwsh" | "powershell" | "sh" | "bash" | "cmd") {
            // Use only literal names after a shell command flag. The arguments
            // and arbitrary command text never appear in the summary.
            let command_start = words.iter().position(|word| {
                ["-command", "-c", "-lc", "/c"].iter().any(|flag| flag.eq_ignore_ascii_case(word))
            }).map(|index| index + 1);
            if let Some(inner) = command_start.and_then(|index| words.get(index).and_then(|word| known(word)).map(|name| (index,name))) {
                return inner;
            }
        }
        (0, binary)
    });
    let binary = operation.map(|(_, binary)| binary).unwrap_or("terminal");
    let kind = match binary {
        "rg" | "grep" | "find" => Some("search"),
        "cat" | "type" | "Get-Content" => Some("read"),
        "Set-Content" | "cp" | "mv" => Some("write"),
        _ => None,
    };
    let allowed: &[&str] = match binary {
        "git" => &["status","diff","log","show","fetch","pull","push","branch","commit","add","checkout","switch","rev-parse","ls-files"],
        "cargo" => &["check","test","build","run","fmt","clippy","metadata"],
        "npm" | "pnpm" | "npx" => &["run","test","build","install","lint","exec"],
        "dotnet" => &["build","test","run","restore"],
        "docker" => &["compose","build","ps","run","logs"],
        "python" | "python3" => &["-m"],
        _ => &[],
    };
    let subcommand = operation.and_then(|(i, _)| words.get(i + 1))
        .and_then(|value| allowed.iter().find(|known| known.eq_ignore_ascii_case(value)).copied());
    let label = match subcommand {
        Some(subcommand) => format!("{binary} {subcommand}"),
        None => binary.to_owned(),
    };
    (binary.to_owned(), kind, label)
}

impl Workbench {
    fn day_count(&mut self, at: Option<&str>, kind: &'static str, label: &str) {
        let Some(day) = at.and_then(activity::local_date) else { return; };
        let key = (day, kind, label.to_owned());
        if let Some(count) = self.day_counts.get_mut(&key) {
            *count = count.saturating_add(1);
        } else {
            if self.day_counts.len() >= DAILY_EVENTS {
                self.day_counts_truncated = true;
                if self.day_counts.first_key_value().is_none_or(|(oldest, _)| oldest.0 > key.0) {
                    return;
                }
                self.day_counts.pop_first();
            }
            self.day_counts.insert(key, 1);
        }
    }

    fn turn_index(&mut self, current: u64, payload: &Value, activate: bool) -> u64 {
        let Some(id) = activity::identifier(&payload["turn_id"]).map(hash) else {
            return self.active_turn.unwrap_or(current);
        };
        let index = if let Some(&existing) = self.turn_ids.get(&id) {
            existing
        } else {
            if self.turn_ids.len() >= COUNTERS {
                if let Some(oldest) = self
                    .turn_ids
                    .iter()
                    .min_by_key(|(_, turn)| **turn)
                    .map(|(key, _)| *key)
                {
                    self.turn_ids.remove(&oldest);
                }
            }
            self.next_turn += 1;
            self.turn_ids.insert(id, self.next_turn);
            self.next_turn
        };
        if activate {
            self.active_turn = Some(index);
        }
        index
    }

    fn turn(&mut self, number: u64) -> &mut Turn {
        if !self.turns.contains_key(&number) && self.turns.len() >= ROWS {
            self.turns.pop_first();
            self.truncated = true;
        }
        self.turns.entry(number).or_insert_with(|| Turn {
            turn: number,
            ..Turn::default()
        })
    }

    fn trace(
        &mut self,
        category: &'static str,
        label: impl Into<String>,
        bytes: Option<u64>,
        turn: u64,
        at: Option<&str>,
        status: &'static str,
    ) {
        self.sequence += 1;
        // These are payload-length estimates, separate from reported context tokens.
        let estimate = bytes.map(|n| n.div_ceil(4));
        let group = self.categories.entry(category).or_default();
        group.count += 1;
        if let Some(n) = bytes {
            group.bytes = Some(group.bytes.unwrap_or(0).saturating_add(n));
        }
        if let Some(n) = estimate {
            group.estimated_tokens = Some(group.estimated_tokens.unwrap_or(0).saturating_add(n));
        }
        self.truncated |= push(
            &mut self.trace,
            Trace {
                sequence: self.sequence,
                turn,
                at: at.map(str::to_owned),
                category,
                label: label.into(),
                bytes,
                estimated_tokens: estimate,
                status,
                call_id: None,
                tool: None,
                duration_ms: None,
                exit_code: None,
            },
            ROWS,
        );
    }

    pub(super) fn observed(&mut self, entry: &Value, current: u64, at: Option<&str>) {
        let p = &entry["payload"];
        let item = &p["item"];
        let kind = p["type"].as_str().unwrap_or_default();
        let start =
            matches!(kind, "task_started" | "turn_started") || entry["type"] == "turn_context";
        let turn = self.turn_index(current, p, start);
        match (entry["type"].as_str().unwrap_or_default(), kind) {
            ("session_meta", _) => {
                self.cli_version = name(&p["cli_version"])
                    .or_else(|| {
                        p["cli_version"].as_str().filter(|s| {
                            s.len() <= 32
                                && s.bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                        })
                    })
                    .map(str::to_owned);
                let subagent = &p["source"]["subagent"];
                let spawn = &subagent["thread_spawn"];
                self.parent_thread = spawn["parent_thread_id"]
                    .as_str()
                    .or_else(|| subagent["parent_thread_id"].as_str())
                    .or_else(|| p["parent_thread_id"].as_str())
                    .and_then(super::parse_reference);
                self.agent_label = agent_label(&spawn["agent_nickname"])
                    .or_else(|| agent_label(&p["agent_nickname"]));
            }
            ("turn_context", _) => {
                self.last_effort = match p["effort"]
                    .as_str()
                    .or_else(|| p["reasoning_effort"].as_str())
                {
                    Some("none") => Some("none"),
                    Some("minimal") => Some("minimal"),
                    Some("low") => Some("low"),
                    Some("medium") => Some("medium"),
                    Some("high") => Some("high"),
                    Some("xhigh") => Some("xhigh"),
                    _ => None,
                };
                self.last_mode = match p["collaboration_mode"]["mode"]
                    .as_str()
                    .or_else(|| p["mode"].as_str())
                {
                    Some("plan") => Some("plan"),
                    Some("default") => Some("default"),
                    _ => None,
                };
                if let Some(skill) = name(&p["skill"]) {
                    add(&mut self.skills, skill);
                    self.day_count(at, "skill", skill);
                }
            }
            ("response_item", "message") => self.message(p, turn, at),
            ("response_item", "reasoning") => {
                self.trace("thinking", "reasoning-metadata", None, turn, at, "observed")
            }
            ("event_msg", "task_started" | "turn_started") => {
                let row = self.turn(turn);
                row.at = at.map(str::to_owned);
                row.started_at = row.at.clone();
                row.status = Some("running");
            }
            (
                "event_msg",
                "task_complete" | "turn_completed" | "task_failed" | "turn_failed" | "task_aborted"
                | "turn_aborted",
            ) => {
                let outcome = match kind {
                    "task_complete" | "turn_completed" => "succeeded",
                    "task_failed" | "turn_failed" => "failed",
                    _ => "aborted",
                };
                let row = self.turn(turn);
                row.completed_at = at.map(str::to_owned);
                if row.at.is_none() {
                    row.at = row.completed_at.clone();
                }
                row.status = Some(outcome);
                row.duration_ms = p["duration_ms"].as_u64().or_else(|| {
                    row.started_at
                        .as_deref()
                        .zip(at)
                        .and_then(|(begin, end)| activity::elapsed_millis(begin, end))
                });
                row.time_to_first_token_ms = p["time_to_first_token_ms"].as_u64();
            }
            ("response_item", "function_call" | "custom_tool_call" | "local_shell_call") => {
                self.tool(p, turn, at)
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") => {
                let bytes = p["output"].as_str().map(|value| value.len() as u64);
                let id = event_id(p);
                let command = id.and_then(|id| self.commands.iter().rev().find(|row| row.key == Some(id)));
                let outcome = command.map(|row| (row.status, row.duration_ms, row.exit_code, row.name.clone()));
                self.trace("tool", "tool-result", bytes, turn, at, "observed");
                if let Some(row) = self.trace.back_mut() {
                    row.call_id = call_ref(id);
                    if let Some((state, duration, exit_code, tool)) = outcome {
                        row.status = state;
                        row.duration_ms = duration;
                        row.exit_code = exit_code;
                        row.tool = Some(tool);
                    }
                }
            }
            ("event_msg", "exec_command_begin" | "exec_command_end") => {
                self.command(p, turn, at, kind == "exec_command_end")
            }
            ("event_msg", "item_completed") => match item["type"].as_str() {
                Some("command_execution" | "commandExecution" | "CommandExecution") => {
                    self.command(item, turn, at, true)
                }
                Some("file_change" | "fileChange" | "FileChange") => {
                    self.paths(item, "write", "file-change", turn, at)
                }
                Some(
                    "collab_agent_tool_call"
                    | "collabAgentToolCall"
                    | "sub_agent_activity"
                    | "subAgentActivity",
                ) => self.agent(item, "activity", turn, at),
                Some("mcp_tool_call" | "mcpToolCall") => self.tool(item, turn, at),
                Some("image_generation" | "imageGeneration") => {
                    self.attachment("image", None, None, turn, at)
                }
                _ => {}
            },
            ("event_msg", "patch_apply_end" | "patch_apply_begin") => {
                self.paths(p, "write", "apply_patch", turn, at)
            }
            ("event_msg", "view_image_tool_call") => self.paths(p, "image", "view_image", turn, at),
            (
                "event_msg",
                "collab_agent_spawn_end"
                | "sub_agent_activity"
                | "collab_close_end"
                | "collab_resume_end"
                | "collab_agent_interaction_end",
            ) => self.agent(p, kind_for_agent(kind), turn, at),
            ("event_msg", "context_injected") => {
                self.trace("injected", "context-injected", None, turn, at, "observed")
            }
            ("event_msg", "skill_invoked" | "skill_loaded") => {
                if let Some(skill) = name(&p["skill_name"]).or_else(|| name(&p["name"])) {
                    add(&mut self.skills, skill);
                }
            }
            ("compacted", _) | ("event_msg", "context_compacted") => {
                self.trace("system", "context-compacted", None, turn, at, "observed")
            }
            _ => {}
        }
    }

    fn message(&mut self, p: &Value, turn: u64, at: Option<&str>) {
        let Some(parts) = p["content"].as_array() else {
            return;
        };
        let mut bytes = 0;
        let mut injected = false;
        for part in parts {
            if let Some(text) = part["text"].as_str() {
                bytes += text.len() as u64;
                injected |= [
                    "# AGENTS",
                    "<environment_context>",
                    "<user_instructions>",
                    "<INSTRUCTIONS>",
                    "<RELEVANT_SKILLS>",
                ]
                .iter()
                .any(|pattern| text.trim_start().starts_with(pattern));
            }
            match part["type"].as_str() {
                Some("input_image" | "output_image") => {
                    let inline = part["image_url"]
                        .as_str()
                        .or_else(|| part["image_url"]["url"].as_str());
                    let data =
                        inline
                            .and_then(|value| value.split_once(","))
                            .filter(|(meta, _)| {
                                meta.starts_with("data:image/") && meta.ends_with(";base64")
                            });
                    let mime = data.and_then(|(meta, _)| match meta {
                        "data:image/png;base64" => Some("image/png"),
                        "data:image/jpeg;base64" => Some("image/jpeg"),
                        "data:image/webp;base64" => Some("image/webp"),
                        "data:image/gif;base64" => Some("image/gif"),
                        _ => None,
                    });
                    self.attachment("image", mime, data.map(|(_, v)| v), turn, at);
                }
                Some("input_file" | "output_file") => self.attachment("file", None, None, turn, at),
                _ => {}
            }
        }
        let category = match p["role"].as_str() {
            Some("user") if injected => "injected",
            Some("user") => "user",
            Some("assistant") => "assistant",
            Some("system" | "developer") => "system",
            Some("tool") => "tool",
            _ => return,
        };
        self.trace(category, category, Some(bytes), turn, at, "observed");
    }

    fn attachment(
        &mut self,
        kind: &'static str,
        mime: Option<&'static str>,
        content: Option<&str>,
        turn: u64,
        at: Option<&str>,
    ) {
        let encoded_bytes = content.map(|s| s.len() as u64);
        let bytes = content.and_then(|s| {
            (s.len() >= 4
                && s.len() % 4 == 0
                && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric))
            .then(|| {
                (s.len() as u64 / 4 * 3).saturating_sub(
                    s.bytes().rev().take(2).take_while(|c| *c == b'=').count() as u64,
                )
            })
        });
        self.attachment_count += 1;
        self.truncated |= push(
            &mut self.attachments,
            Attachment {
                kind,
                mime,
                encoded_bytes,
                bytes,
                estimated_tokens: None,
                turn,
                at: at.map(str::to_owned),
            },
            FILES,
        );
    }

    fn tool(&mut self, p: &Value, turn: u64, at: Option<&str>) {
        let call = event_id(p);
        if let Some(id) = call {
            if self.tool_ids.len() >= COUNTERS && !self.tool_ids.contains(&id) {
                self.tool_ids.pop_first();
            }
            if !self.tool_ids.insert(id) {
                return;
            }
        }
        let name = name(&p["name"])
            .or_else(|| name(&p["tool"]))
            .unwrap_or_else(|| {
                if p["type"] == "local_shell_call" {
                    "exec_command"
                } else {
                    "tool"
                }
            });
        let args = p["arguments"].as_str().or_else(|| p["input"].as_str());
        let decoded = args
            .filter(|v| v.len() <= 32 * 1024)
            .and_then(|v| serde_json::from_str::<Value>(v).ok());
        let args_object = decoded
            .as_ref()
            .filter(|value| value.is_object())
            .or_else(|| p["arguments"].is_object().then_some(&p["arguments"]))
            .unwrap_or(&Value::Null);
        self.tool_count += 1;
        add(&mut self.tools, name);
        self.day_count(at, "tool", name);
        self.trace(
            "tool",
            name,
            args.map(|value| value.len() as u64),
            turn,
            at,
            "observed",
        );
        if let Some(row) = self.trace.back_mut() {
            row.call_id = call_ref(call);
            row.tool = Some(name.to_owned());
        }
        match name {
            "exec_command" | "shell_command" | "shell" => {
                let mut command = args_object.clone();
                if command.is_null() {
                    command = json!({"command":p["action"]["command"]});
                }
                command["call_id"] = p["call_id"].clone();
                self.command(&command, turn, at, false);
            }
            "apply_patch" => {
                for line in args.unwrap_or_default().lines().take(200) {
                    for prefix in [
                        "*** Add File: ",
                        "*** Update File: ",
                        "*** Delete File: ",
                        "*** Move to: ",
                    ] {
                        if let Some(path) = line.strip_prefix(prefix) {
                            self.file(path, "write", name, turn, at);
                            break;
                        }
                    }
                }
            }
            "read_file" | "view_file" | "open_file" => {
                self.paths(args_object, "read", name, turn, at)
            }
            "search" | "search_files" | "find_files" => {
                self.paths(args_object, "search", name, turn, at)
            }
            "view_image" => self.paths(args_object, "image", name, turn, at),
            "skill" | "use_skill" => {
                if let Some(skill) = super::workbench::name(&args_object["name"])
                    .or_else(|| super::workbench::name(&args_object["skill"]))
                {
                    add(&mut self.skills, skill);
                    self.day_count(at, "skill", skill);
                }
            }
            _ => {}
        }
    }

    fn paths(&mut self, item: &Value, kind: &'static str, tool: &str, turn: u64, at: Option<&str>) {
        for key in ["path", "file_path", "file", "paths", "files", "changes"] {
            let value = &item[key];
            if let Some(path) = value.as_str() {
                self.file(path, kind, tool, turn, at);
            }
            if let Some(items) = value.as_array() {
                for row in items.iter().take(100) {
                    if let Some(path) = row.as_str().or_else(|| row["path"].as_str()) {
                        self.file(path, kind, tool, turn, at);
                    }
                }
            }
            if let Some(paths) = value.as_object() {
                for path in paths.keys().take(100) {
                    self.file(path, kind, tool, turn, at);
                }
            }
        }
    }

    fn file(&mut self, path: &str, kind: &'static str, tool: &str, turn: u64, at: Option<&str>) {
        let Some(label) = filename(path) else {
            return;
        };
        let (fingerprint, display) = file_identity(path, &label);
        let path_id = format!("{fingerprint:016x}");
        // Action and completion events can report the same operation.
        if self.files.iter().rev().any(|row| row.path_id == path_id && row.kind == kind && row.turn == turn) {
            return;
        }
        if self.file_names.len() < COUNTERS {
            self.file_names.insert(fingerprint);
        }
        self.file_event_count += 1;
        self.turn(turn).files += 1;
        self.truncated |= push(
            &mut self.files,
            FileActivity {
                kind,
                name: label,
                path_id,
                label: display,
                turn,
                at: at.map(str::to_owned),
                tool: tool.into(),
            },
            FILES,
        );
    }

    fn command(&mut self, p: &Value, turn: u64, at: Option<&str>, final_row: bool) {
        let key = event_id(p);
        let command = if p["command"].is_null() {
            &p["cmd"]
        } else {
            &p["command"]
        };
        let (name, file_kind, label) = executable(command);
        let explicit_start = activity::source_timestamp(&p["started_at"])
            .or_else(|| activity::source_timestamp(&p["startedAt"]));
        let exit_code = p["exit_code"].as_i64().or_else(|| p["exitCode"].as_i64());
        let state = exit_code
            .map(|code| if code == 0 { "succeeded" } else { "failed" })
            .unwrap_or_else(|| status(&p["status"]));
        let duration = p["duration_ms"]
            .as_u64()
            .or_else(|| p["durationMs"].as_u64())
            .or_else(|| {
                let d = &p["duration"];
                Some(
                    d["secs"]
                        .as_u64()?
                        .saturating_mul(1000)
                        .saturating_add(d["nanos"].as_u64().unwrap_or_default() / 1_000_000),
                )
            });
        let previous = self.commands.iter().rev().find(|row| key.is_some() && row.key == key);
        let started = explicit_start.or_else(|| previous.and_then(|row| row.started_at.as_deref()))
            .or_else(|| (!final_row).then_some(at).flatten());
        let duration = duration.or_else(|| {
            if !final_row { return None; }
            started.zip(at).and_then(|(begin, end)| activity::elapsed_millis(begin, end))
        });
        let started_at = started.map(str::to_owned);
        let background = p["background"]
            .as_bool()
            .or_else(|| p["is_background"].as_bool())
            .or_else(|| {
                p["source"]
                    .as_str()
                    .filter(|value| matches!(*value, "unified_exec_startup" | "background"))
                    .map(|_| true)
            });
        if final_row {
            if let Some(key) = call_ref(key) {
                let mut associated = false;
                for row in self
                    .trace
                    .iter_mut()
                    .filter(|row| row.call_id.as_deref() == Some(&key))
                {
                    row.status = state;
                    row.duration_ms = duration.or(row.duration_ms);
                    row.exit_code = exit_code.or(row.exit_code);
                    if row.tool.is_none() {
                        row.tool = Some(name.clone());
                    }
                    associated = true;
                }
                if !associated {
                    self.trace("tool", &name, None, turn, at, state);
                    if let Some(row) = self.trace.back_mut() {
                        row.call_id = Some(key);
                        row.tool = Some(name.clone());
                        row.duration_ms = duration;
                        row.exit_code = exit_code;
                    }
                }
            }
        }
        if let Some(row) = self
            .commands
            .iter_mut()
            .rev()
            .find(|row| key.is_some() && row.key == key)
        {
            if final_row {
                row.status = state;
                row.duration_ms = duration.or(row.duration_ms);
                row.exit_code = exit_code.or(row.exit_code);
            }
            if name != "terminal" && (row.label == "terminal" || label.split_whitespace().count() > row.label.split_whitespace().count()) {
                row.label = label;
                row.name = name;
            }
            if started_at.is_some() { row.started_at = started_at; }
            row.background = background.or(row.background);
            return;
        }
        if let Some(kind) = file_kind {
            let text = command
                .as_str()
                .or_else(|| command.as_array()?.last()?.as_str())
                .unwrap_or_default();
            for token in text.split_whitespace().take(30) {
                self.file(token, kind, &name, turn, at);
            }
        }
        self.command_count += 1;
        self.turn(turn).commands += 1;
        add(&mut self.command_counts, &name);
        self.day_count(at, "command", &name);
        self.truncated |= push(
            &mut self.commands,
            Command {
                key,
                call_id: call_ref(key),
                label,
                name,
                status: if final_row { state } else { "observed" },
                turn,
                at: at.map(str::to_owned),
                started_at,
                duration_ms: duration,
                background,
                exit_code,
            },
            FILES,
        );
    }

    fn agent(&mut self, p: &Value, kind: &'static str, turn: u64, at: Option<&str>) {
        let hints = [
            "receiver_thread_id",
            "new_thread_id",
            "agent_id",
            "agentId",
            "threadId",
        ];
        let ids = hints
            .iter()
            .find_map(|key| activity::identifier(&p[*key]))
            .into_iter()
            .chain(
                p["receiver_thread_ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(activity::identifier),
            )
            .chain(
                p["receiverThreadIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(activity::identifier),
            );
        for child in ids.take(16) {
            let id = format!("agent-{:08x}", hash(child) as u32);
            let label = agent_label(&p["nickname"])
                .or_else(|| agent_label(&p["agent_nickname"]))
                .unwrap_or_else(|| "agent".into());
            let state = match (kind, status(&p["status"])) {
                ("spawn", "unknown" | "succeeded") => "spawned",
                ("close", "unknown" | "succeeded") => "detached",
                ("resume", "unknown" | "succeeded") => "running",
                (_, observed) => observed,
            };
            if let Some(existing) = self.agents.iter_mut().find(|row| row.id == id) {
                if state != "unknown" { existing.status = state; }
                if label != "agent" { existing.label = label; }
                existing.kind = kind;
                if at.is_some() && super::is_current(existing.at.as_deref(),at) {
                    existing.at = at.map(str::to_owned);
                }
                continue;
            }
            self.agent_count += 1;
            self.turn(turn).agents += 1;
            self.truncated |= push(
                &mut self.agents,
                Agent {
                    kind,
                    id,
                    label,
                    status: state,
                    turn,
                    at: at.map(str::to_owned),
                    relationship: "observed-child",
                },
                FILES,
            );
        }
    }

    pub(super) fn point(
        &mut self,
        turn: u64,
        payload: &Value,
        at: Option<&str>,
        count: u64,
        window: Option<u64>,
        total: Option<u64>,
        input: Option<u64>,
        output: Option<u64>,
        revisions: u64,
    ) {
        let turn = self.turn_index(turn, payload, false);
        let recent = &payload["info"]["last_token_usage"];
        let cumulative = &payload["info"]["total_token_usage"];
        self.recent_usage = recent.is_object().then(|| activity::TokenAmounts::read(recent));
        self.cumulative_usage = cumulative.is_object().then(|| activity::TokenAmounts::read(cumulative));
        let previous = self.trend.back();
        if previous.is_some_and(|point| {
            point.turn == turn && point.context_tokens == count && point.total_tokens == total
        }) {
            return;
        }
        let delta = previous.and_then(|point| {
            i64::try_from(i128::from(count) - i128::from(point.context_tokens)).ok()
        });
        let point = Point {
            step: previous.map_or(1, |p| p.step + 1),
            turn,
            at: at.map(str::to_owned),
            context_tokens: count,
            context_window: window,
            total_tokens: total,
            input_tokens: input,
            output_tokens: output,
            delta_tokens: delta,
            compaction: revisions > self.last_compaction,
        };
        self.last_compaction = revisions;
        self.truncated |= push(&mut self.trend, point, TRENDS);
        let history = self.turn(turn);
        history.context_tokens = Some(count);
        history.total_tokens = total;
        history.delta_tokens = delta;
        if history.at.is_none() {
            history.at = at.map(str::to_owned);
        }
    }

    pub(super) fn snapshot<'a>(
        &self,
        session: &SessionSnapshot,
        partial: bool,
        children: impl Iterator<Item = &'a SessionSnapshot>,
    ) -> Value {
        let categories: Vec<_> = self.categories.iter().map(|(category, group)| json!({"category":category,"count":group.count,"bytes":group.bytes,"estimatedTokens":group.estimated_tokens})).collect();
        let turns: Vec<_> = self.turns.values().rev().collect();
        let files = match self.file_names.len() {
            COUNTERS => self.file_event_count,
            value => value as u64,
        };
        let mut agents = self.agents.clone();
        for child in children.take(FILES) {
            let id = format!("agent-{:08x}", hash(child.thread_id.as_str()) as u32);
            let state = child
                .workbench
                .turns
                .last_key_value()
                .and_then(|(_, row)| row.status)
                .unwrap_or("unknown");
            if let Some(row) = agents.iter_mut().find(|item| item.id == id) {
                if row.label == "agent" {
                    if let Some(label) = &child.workbench.agent_label { row.label.clone_from(label); }
                }
                if child.activity.sampled_at.is_some()
                    && super::is_current(row.at.as_deref(),child.activity.sampled_at.as_deref())
                {
                    row.at.clone_from(&child.activity.sampled_at);
                    if state != "unknown" && row.status != "detached" { row.status = state; }
                }
                continue;
            }
            agents.push_back(Agent {
                kind: "spawn",
                id,
                label: child
                    .workbench
                    .agent_label
                    .clone()
                    .unwrap_or_else(|| "agent".into()),
                status: state,
                turn: 0,
                at: child.activity.sampled_at.clone(),
                relationship: "rollout-parent",
            });
        }
        let agent_count = self.agent_count.max(agents.len() as u64);
        json!({
            "source":"rollout", "sampledAt":session.activity.sampled_at, "coverage": if partial { "partial" } else { "observed" },
            "usageScopes":{"recentRequest":self.recent_usage,"sessionTotal":self.cumulative_usage,"sampledAt":session.sampled_at},
            "counts":{"user":self.categories.get("user").map_or(0,|category|category.count),"files":files,"tools":self.tool_count,"commands":self.command_count,"changes":session.activity.changes.len(),"agents":agent_count,"attachments":self.attachment_count},
            "context":{"categories":categories,"entries":self.trace,"estimated":true,"unattributedTokens":null},
            "trace":self.trace,"trend":self.trend,"turns":turns,"files":self.files,"commands":self.commands,"agents":agents,"attachments":self.attachments,
            "technical":{"model":session.activity.model,"mode":self.last_mode,"reasoningEffort":self.last_effort,"cliVersion":self.cli_version,"source":session.activity.session_source,"contextWindow":session.context_window,"accountScope":session.activity.account_scope,"localAttachmentRead":false,"attachmentCoverage":"inline-metadata-only","provenance":"rollout"},
            "truncated":self.truncated || session.activity.requests_truncated,
        })
    }
}

fn agent_label(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|text| {
            text.len() <= 25
                && !sensitive(text)
                && text.chars().all(|c| c.is_alphabetic() || c == ' ')
        })
        .map(str::to_owned)
}

fn kind_for_agent(kind: &str) -> &'static str {
    match kind {
        "collab_agent_spawn_end" => "spawn",
        "collab_close_end" => "close",
        "collab_resume_end" => "resume",
        _ => "activity",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_identity_distinguishes_same_names_and_hides_parent_paths() {
        let mut view = Workbench::default();
        view.file(r"D:\workspace\src\main.rs", "read", "read_file", 3, None);
        view.file("D:/workspace/src/./main.rs", "read", "read_file", 3, None);
        view.file("D:/workspace/tests/main.rs", "read", "read_file", 3, None);
        view.file("D:/workspace/credentials.json", "read", "read_file", 3, None);
        assert_eq!(view.files.len(), 2);
        assert_eq!(view.files[0].label, "src/main.rs");
        assert_eq!(view.files[1].label, "tests/main.rs");
        assert_ne!(view.files[0].path_id, view.files[1].path_id);
        for row in &view.files {
            assert!(!serde_json::to_string(row).unwrap().contains("workspace"));
        }
    }

    #[test]
    fn safe_command_label_and_trace_keep_only_observed_timing() {
        let mut view = Workbench::default();
        let start = Some("2026-12-01T13:00:00Z");
        let end = Some("2026-12-01T13:00:02Z");
        let payload = json!({"id":"synthetic-command","command":"pwsh -NoProfile -Command 'git status omitted'","exit_code":7});
        view.command(&payload, 3, start, false);
        view.command(&payload, 3, end, true);
        assert_eq!(view.commands.len(), 1);
        let command = &view.commands[0];
        assert_eq!(command.label, "git status");
        assert_eq!(command.started_at.as_deref(), start);
        assert_eq!(command.duration_ms, Some(2000));
        assert_eq!(view.trace[0].exit_code, Some(7));
        assert_eq!(view.trace[0].duration_ms, Some(2000));
        assert!(!serde_json::to_string(command).unwrap().contains("omitted"));
    }
}
