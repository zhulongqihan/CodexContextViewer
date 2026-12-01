"""Read precisely two opted-in Codex rollout records without enumerating sessions."""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path
from uuid import UUID


MARKERS = {"A": "CCV-SPIKE-ALPHA", "B": "CCV-SPIKE-BETA"}
LOOKUP = "SELECT rollout_path FROM threads WHERE id = ? COLLATE BINARY"
MAX_ROLLOUT_BYTES = 8 * 1024 * 1024
TOKEN_FIELDS = (
    "input_tokens", "cached_input_tokens", "cache_write_input_tokens",
    "output_tokens", "reasoning_output_tokens", "total_tokens",
)


class GuardError(Exception):
    pass


def check_plain_path(path: Path) -> None:
    if not path.is_absolute():
        raise GuardError("non-absolute-path")
    for part in (path, *path.parents):
        if part.is_symlink() or getattr(part.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise GuardError("reparse-point")


def parse_ids(values: list[str]) -> list[str]:
    guard = r"(?:codex://threads/)?([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})"
    if not isinstance(values, list) or len(values) != 2:
        raise GuardError("two-references-required")
    ids = []
    for value in values:
        match = re.fullmatch(guard, value) if isinstance(value, str) else None
        if not match:
            raise GuardError("invalid-reference")
        ids.append(str(UUID(match[1])))
    if len(set(ids)) != 2:
        raise GuardError("references-must-be-distinct")
    return ids


def file_stamp(info: os.stat_result) -> tuple[int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def resolve_rollouts(home: Path, ids: list[str]) -> list[Path]:
    db = home / "state_5.sqlite"
    check_plain_path(db)
    before = file_stamp(db.stat())
    # Immutable mode reads the main DB in place without creating or updating WAL/SHM.
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro&immutable=1", uri=True)) as conn:
        conn.enable_load_extension(False)
        conn.execute("PRAGMA query_only=ON")

        def exact_lookup_only(action, table, column, database, source):
            if action == sqlite3.SQLITE_SELECT or (
                action == sqlite3.SQLITE_READ and database == "main" and table == "threads"
                and column in {"id", "rollout_path"} and source is None
            ):
                return sqlite3.SQLITE_OK
            return sqlite3.SQLITE_DENY

        conn.set_authorizer(exact_lookup_only)
        paths = []
        for thread_id in ids:
            plan = conn.execute("EXPLAIN QUERY PLAN " + LOOKUP, (thread_id,)).fetchall()
            if len(plan) != 1 or not plan[0][3].startswith("SEARCH threads USING INDEX ") or "(id=?)" not in plan[0][3]:
                raise GuardError("lookup-did-not-use-exact-id-index")
            row = conn.execute(LOOKUP, (thread_id,)).fetchone()
            if row is None:
                raise GuardError("exact-id-not-found-in-read-only-index")
            path = Path(os.path.normpath(row[0].removeprefix("\\\\?\\")))
            relative = path.relative_to(home)
            if len(relative.parts) < 2 or relative.parts[0] not in {"sessions", "archived_sessions"}:
                raise GuardError("unexpected-rollout-root")
            filename = rf"rollout-\d{{4}}-\d{{2}}-\d{{2}}T\d{{2}}-\d{{2}}-\d{{2}}-{re.escape(thread_id)}\.jsonl"
            if not re.fullmatch(filename, path.name):
                raise GuardError("rollout-name-id-mismatch")
            check_plain_path(path)
            paths.append(path)
    if before != file_stamp(db.stat()):
        raise GuardError("main-db-changed-during-read")
    if paths[0] == paths[1]:
        raise GuardError("duplicate-rollout-path")
    return paths


def integers(obj: dict, keys: tuple[str, ...]) -> dict:
    return {key: obj[key] for key in keys if type(obj.get(key)) is int and obj[key] >= 0}


def usage_of(obj: object) -> dict:
    return integers(obj, TOKEN_FIELDS) if isinstance(obj, dict) else {}


def quota_snapshot(data: object) -> dict:
    if not isinstance(data, dict):
        return {}
    result = {}
    for name in ("primary", "secondary"):
        bucket = data.get(name)
        if not isinstance(bucket, dict):
            continue
        row = integers(bucket, ("window_minutes", "resets_at"))
        percent = bucket.get("used_percent")
        if type(percent) in (float, int) and 0 <= percent <= 100:
            row["used_percent"] = percent
        result[name] = row
    return result


def read_thread(path: Path, thread_id: str) -> tuple[dict, dict]:
    with path.open("rb") as file:
        before = file_stamp(os.fstat(file.fileno()))
        if before[2] <= 0 or before[2] > MAX_ROLLOUT_BYTES:
            raise GuardError("unsupported-rollout-size")
        header = json.loads(file.readline())
        if header.get("type") != "session_meta" or header.get("payload", {}).get("id") != thread_id:
            raise GuardError("session-meta-id-mismatch")
        # Parse only the two proven matching files. Never export arbitrary messages or payloads.
        contents = file.read(before[2] - file.tell())
        if before != file_stamp(os.fstat(file.fileno())) or before != file_stamp(path.stat()):
            raise GuardError("rollout-changed-during-read")

    assistant = []
    prompts = []
    snapshots = []
    records = []
    compaction = {"rolloutCompacted": 0, "contextCompactedEvent": 0, "completedCompactionItem": 0}
    terminated = contents.endswith(b"\n")
    lines = contents.split(b"\n")
    lines.pop()
    for line in lines:
        if not line.strip():
            continue
        event = json.loads(line)
        payload = event.get("payload")
        kind = event.get("type")
        if not isinstance(payload, dict):
            continue
        event_type = payload.get("type")
        if kind == "response_item" and event_type == "message" and isinstance(payload.get("content"), list):
            for part in payload["content"]:
                if not isinstance(part, dict) or not isinstance(part.get("text"), str):
                    continue
                text = part["text"]
                if payload.get("role") == "assistant" and part.get("type") == "output_text" and text in MARKERS.values():
                    assistant.append(text)
                if payload.get("role") == "user" and part.get("type") == "input_text" and any(marker in text for marker in MARKERS.values()):
                    prompts.append(text)
        if kind == "token_usage_record" and payload.get("thread_id") == thread_id:
            records.append({
                "request": usage_of(payload.get("usage")),
                "turn": usage_of(payload.get("turn_token_usage")),
                "thread": usage_of(payload.get("thread_token_usage")),
                "hasTurnId": isinstance(payload.get("turn_id"), str) and bool(payload["turn_id"]),
            })
        if kind == "event_msg" and event_type == "token_count":
            info = payload.get("info")
            timestamp = event.get("timestamp")
            timestamp_pattern = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z"
            timestamp = timestamp if isinstance(timestamp, str) and re.fullmatch(timestamp_pattern, timestamp) else None
            snapshot = {"timestamp": timestamp, "rateLimits": quota_snapshot(payload.get("rate_limits"))}
            if isinstance(info, dict):
                snapshot.update({
                    "lastUsage": usage_of(info.get("last_token_usage")),
                    "totalUsage": usage_of(info.get("total_token_usage")),
                    "contextWindow": integers(info, ("model_context_window",)).get("model_context_window"),
                })
                used = snapshot["lastUsage"].get("total_tokens")
                limit = snapshot["contextWindow"]
                if used is not None and limit:
                    snapshot["rawContextPercent"] = round(used * 100 / limit, 4)
            snapshots.append(snapshot)
        if kind == "compacted":
            compaction["rolloutCompacted"] += 1
        if kind == "event_msg" and event_type == "context_compacted":
            compaction["contextCompactedEvent"] += 1
        if kind == "event_msg" and event_type == "item_completed":
            item = payload.get("item")
            if isinstance(item, dict) and item.get("type") in {"context_compaction", "contextCompaction", "ContextCompaction"}:
                compaction["completedCompactionItem"] += 1

    if len(assistant) != 1 or len(prompts) != 1 or assistant[0] not in prompts[0]:
        raise GuardError("expected-synthetic-exchange-not-unique")
    alias = next(key for key, value in MARKERS.items() if value == assistant[0])
    index = {"alias": alias, "threadId": thread_id, "userText": prompts[0], "assistantText": assistant[0]}
    cwd = header["payload"].get("cwd")
    return {
        "alias": alias,
        "fileNameAndSessionMetaMatched": True,
        "projectDirectoryMatched": isinstance(cwd, str) and Path(cwd) == Path(__file__).resolve().parents[1],
        "partialTailIgnored": not terminated,
        "tokenCountSamples": len(snapshots),
        "latestTokenCount": snapshots[-1] if snapshots else None,
        "matchedTokenUsageRecords": len(records),
        "latestMatchedTokenUsageRecord": records[-1] if records else None,
        "compactionObservations": compaction,
    }, index


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", action="store_true")
    parser.add_argument("--run-root", type=Path, default=os.environ.get("CCV_RUN_ROOT"))
    args = parser.parse_args()
    if os.environ.get("CCV_DISABLE_ROLLOUTS") == "1":
        raise GuardError("rollout-access-disabled")
    ids = parse_ids(json.load(sys.stdin))
    fixture = os.environ.get("CCV_TEST_CODEX_HOME")
    if fixture:
        home = Path(fixture)
        root = args.run_root
        if root is None or not root.is_absolute() or not home.is_absolute() or ".." in home.parts or ".." in root.parts:
            raise GuardError("fixture-root-outside-viewer-runtime")
        profile = os.environ.get("USERPROFILE")
        if profile:
            host_store = Path(profile) / ".codex"
            if home == host_store or host_store in home.parents or root == host_store or host_store in root.parents:
                raise GuardError("fixture-root-must-be-outside-host-store")
        check_plain_path(root)
        check_plain_path(home)
        if root not in home.parents:
            raise GuardError("fixture-root-outside-viewer-runtime")
    elif os.environ.get("CCV_ALLOW_LIVE_TESTS") == "1":
        home = Path(os.environ["USERPROFILE"]) / ".codex"
    else:
        raise GuardError("set-a-synthetic-store-or-explicitly-enable-live-tests")
    paths = resolve_rollouts(home, ids)
    rows = [read_thread(path, thread_id) for path, thread_id in zip(paths, ids, strict=True)]
    rows.sort(key=lambda row: row[0]["alias"])
    if [row[0]["alias"] for row in rows] != ["A", "B"]:
        raise GuardError("synthetic-aliases-not-distinct")
    evidence = {
        "access": {
            "query": "parameterized-exact-index",
            "databaseMode": "read-only-immutable",
            "selectedRows": 2,
            "openedAndVerifiedRollouts": 2,
            "explicitWalOrShmFileAccess": False,
        },
        "threads": [row[0] for row in rows],
    }
    output = {"evidence": evidence, "index": [row[1] for row in rows]} if args.bundle else evidence
    print(json.dumps(output, ensure_ascii=True, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except GuardError as exc:
        print(f"Spike-2 data guard stopped: {exc}", file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, sqlite3.Error, TypeError, KeyError, AttributeError) as exc:
        print(f"Spike-2 data read failed: {type(exc).__name__}", file=sys.stderr)
        sys.exit(2)
