"""Measure a live WAL and its side files using only a Viewer-owned fixture."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import stat
import tempfile
from contextlib import closing
from pathlib import Path

def validate_directory(path: Path, *, create: bool = False) -> None:
    if not path.is_absolute() or ".." in path.parts:
        raise RuntimeError("invalid-fixture-root")
    for ancestor in (*reversed(path.parents), path):
        try:
            attributes = getattr(ancestor.lstat(), "st_file_attributes", 0)
        except FileNotFoundError:
            if not create:
                raise
            ancestor.mkdir()
            attributes = 0
        if ancestor.is_symlink() or attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise RuntimeError("linked-fixture-path")
    if path.resolve(strict=True) != path or not path.is_dir():
        raise RuntimeError("invalid-fixture-root")


def state(path: Path) -> tuple[int, str]:
    body = path.read_bytes()
    return len(body), hashlib.sha256(body).hexdigest()


def run(root: Path) -> dict:
    database = root / "fixture.sqlite"
    journal = Path(str(database) + "-wal")
    shared = Path(str(database) + "-shm")

    with closing(sqlite3.connect(database)) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)")
        writer.commit()
        writer.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        checkpoint = state(database)
        writer.execute("INSERT INTO threads VALUES (?, ?)", ("fixture-thread", "fixture-rollout"))
        writer.commit()
        at_commit = {path.name: state(path) for path in (database, journal, shared)}
        readonly_uri = database.as_uri() + "?mode=ro"
        with closing(sqlite3.connect(readonly_uri, uri=True)) as reader:
            reader.execute("PRAGMA query_only=ON")
            row = reader.execute("SELECT rollout_path FROM threads WHERE id = ?", ("fixture-thread",)).fetchone()
            while_reading = {path.name: state(path) for path in (database, journal, shared)}
        after_read = {path.name: state(path) for path in (database, journal, shared)}
        no_main_checkpoint = at_commit["fixture.sqlite"] == checkpoint
        assert row == ("fixture-rollout",) and no_main_checkpoint
        return {
            "sqliteVersion": sqlite3.sqlite_version,
            "source": "viewer-owned-fixture",
            "rowAvailableOnlyFromWal": no_main_checkpoint and at_commit["fixture.sqlite-wal"][0] > 0,
            "modeRoReadSucceeded": row == ("fixture-rollout",),
            "changesDuringReader": sorted(name for name in at_commit if at_commit[name] != while_reading[name]),
            "changesAfterReader": sorted(name for name in at_commit if at_commit[name] != after_read[name]),
            "liveHostSqliteConnectionAttempted": False,
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    default = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "CodexContextViewer-Dev"
    parser.add_argument("runtime", nargs="?", type=Path, default=Path(os.environ.get("CCV_RUN_ROOT") or default))
    runtime = parser.parse_args().runtime
    if runtime == Path(runtime.anchor):
        raise RuntimeError("invalid-fixture-root")
    profile = os.environ.get("USERPROFILE")
    if profile:
        host_store = Path(profile) / ".codex"
        if runtime == host_store or host_store in runtime.parents:
            raise RuntimeError("fixture-root-must-be-outside-host-store")
    fixture_root = runtime / "collectors"
    validate_directory(fixture_root, create=True)
    with tempfile.TemporaryDirectory(dir=fixture_root, prefix="wal-fixture-") as directory:
        root = Path(directory)
        validate_directory(root)
        assert root.parent == fixture_root
        result = run(root)
    result["fixtureDirectoryReleased"] = not root.exists()
    print(json.dumps(result, ensure_ascii=True, sort_keys=True))


if __name__ == "__main__":
    main()

