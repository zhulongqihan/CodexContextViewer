import csv
import difflib
import hashlib
import io
import json
import os
import re
import stat
import tempfile
from collections import Counter
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[1]
DEFAULT_RUN_ROOT = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "CodexContextViewer-Dev"
RUNTIME = Path(os.environ.get("CCV_RUN_ROOT") or DEFAULT_RUN_ROOT)
REFERENCE_REQUESTED = bool(os.environ.get("CCV_BASELINE_ROOT"))
REFERENCE_ROOT = Path(os.environ.get("CCV_BASELINE_ROOT") or PROJECT)
AUDIT = Path(os.environ.get("CCV_BASELINE_AUDIT_ROOT") or REFERENCE_ROOT)
COPIES = Path(os.environ.get("CCV_BASELINE_WORK_COPIES") or PROJECT / "baseline")
REPORT = RUNTIME / "evidence" / ("Baseline.json" if REFERENCE_REQUESTED else "Baseline-Public.json")

PLAN_FILE = REFERENCE_ROOT / "研发计划.md"
DIFFICULTY_FILE = REFERENCE_ROOT / "功能难度与优先级.md"
INDEX_FILE = AUDIT / "功能索引.md"
MATRIX_FILE = AUDIT / "实机功能覆盖矩阵.csv"
SCREENSHOTS_FILE = AUDIT / "截图取证状态.md"
RECORD_FILE = AUDIT / "实机截图与覆盖记录.md"
CONTROLS_FILE = AUDIT / "参考版控件清单.csv"
BASELINE_HASHES = {
    PLAN_FILE: "321d15a7fdf7b2a4207ac460bb3b245ac7d4429c016d5acb70a85041264d45ba",
    DIFFICULTY_FILE: "23714cf82acfe17ddd4f5979896d744ad0bcd61b3998be9309dc67d42705b15a",
    INDEX_FILE: "631f9d217d4f99aec0407696379c8d1cb73a65d6ac2cee03cb060255a0bff261",
    MATRIX_FILE: "295c14dd4cad257ae849d4ae873aa7b9b482b537a241161f5d4011dafe016b0f",
    SCREENSHOTS_FILE: "962aec0de784b1be7e20bdf159ab185da7b5128e86ea9bc4a78d57a6d16d9da2",
    RECORD_FILE: "574bd9f6001ab6ec5f95267aec0bb18bc29482905f654d882b1d6c11810b8892",
    CONTROLS_FILE: "8e342c2d222278ef9904f8be5a2d7c6d4f4ba2b19f7f97d4f7a94032a26dde17",
}
PHASE_COUNTS = {"M0": 3, "M1": 7, "M2": 35, "M3a": 33, "M3b": 12, "M4": 26}
FEATURE_ID = r"[A-Z]{3,4}-\d{2}"
BADGE_NOTE = (
    "参考版模型列表的 `New`、`Leaving Soon` 和档位徽标纳入 QTA-09 的核验范围。"
    "各标签的显示条件及实机画面待单独核对。 "
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_path(path):
    require(path.is_absolute() and ".." not in path.parts, "Expected an absolute path without parent segments.")
    profile = os.environ.get("USERPROFILE")
    if profile:
        host_store = Path(profile) / ".codex"
        require(host_store != path and host_store not in path.parents, "A baseline path must be outside the host data store.")
    for item in (*reversed(path.parents), path):
        try:
            attributes = getattr(item.lstat(), "st_file_attributes", 0)
        except FileNotFoundError:
            continue
        require(not item.is_symlink() and not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT, f"路径为重解析点：{item}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_baselines():
    sources = {}
    for path, expected_hash in BASELINE_HASHES.items():
        check_path(path)
        data = path.read_bytes()
        require(sha256(data) == expected_hash, f"只读基线内容与定稿不符：{path}")
        sources[path] = data.decode("utf-8")
    return sources


def expected_copies(sources):
    screenshots = sources[SCREENSHOTS_FILE]
    marker = "## 业务索引规则"
    before, after = screenshots.split(marker, 1)
    require("\\`" not in before and after.count("\\`") == 374, "截图取证状态误转义范围与基线不符")
    fixed_screenshots = before + marker + after.replace("\\`", "`")

    index = sources[INDEX_FILE]
    prefix = r"(?m)^(- \*\*QTA-09\*\* .+?)(\[顶栏徽标与提示\])"
    fixed_index, count = re.subn(prefix, lambda match: match[1] + BADGE_NOTE + match[2], index)
    require(count == 1, "无法唯一定位 QTA-09")
    return {SCREENSHOTS_FILE: fixed_screenshots, INDEX_FILE: fixed_index}


def expected_diff(sources, copies):
    return "\n".join(
        line
        for source, new in copies.items()
        for line in difflib.unified_diff(
            sources[source].splitlines(), new.splitlines(),
            fromfile=f"原件/{source.name}", tofile=f"baseline/{source.name}", lineterm="",
        )
    ) + "\n"


def plan_assignments(plan):
    lines = re.findall(r"(?m)^\*\*编号\*\* ([^\r\n]+)", plan)
    require(len(lines) == len(PHASE_COUNTS), "阶段编号声明数量与定稿不符")
    phases = {}
    for (phase, count), line in zip(PHASE_COUNTS.items(), lines):
        ids = []
        for token in line.split("、"):
            match = re.fullmatch(r"`([A-Z]{3,4})-(\d{2})(?:–(\d{2}))?`", token)
            require(match is not None, f"无法解析 {phase} 阶段编号：{token}")
            group, start, end = match.groups()
            ids.extend(f"{group}-{n:02}" for n in range(int(start), int(end or start) + 1))
        require(len(ids) == count, f"{phase} 阶段应有 {count} 个编号")
        phases[phase] = ids
    return phases


def csv_rows(sources, path):
    return list(csv.DictReader(io.StringIO(sources[path].removeprefix("\ufeff"), newline="")))


class AssetLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("src"):
            self.paths.append(attrs["src"])
        if tag == "link" and attrs.get("rel") == "stylesheet" and attrs.get("href"):
            self.paths.append(attrs["href"])


def verify_public():
    for location in (PROJECT, RUNTIME, REPORT):
        check_path(location)
    require(RUNTIME != Path(RUNTIME.anchor), "Use a dedicated Viewer runtime.")
    versions = {}
    manifest = PROJECT / "src-tauri" / "Cargo.toml"
    lock = manifest.with_name("Cargo.lock")
    config = manifest.with_name("tauri.conf.json")
    for location in (manifest, lock, config):
        check_path(location)
    versions["cargo"] = re.search(r'^version = "([^"]+)"', manifest.read_text(encoding="utf-8"), re.M).group(1)
    versions["lock"] = re.search(r'^name = "ccv-host"\nversion = "([^"]+)"', lock.read_text(encoding="utf-8"), re.M).group(1)
    versions["tauri"] = json.loads(config.read_text(encoding="utf-8"))["version"]
    require(len(set(versions.values())) == 1, "Viewer version differs across build manifests.")

    frontend = PROJECT / "m1-view"
    checks = {}
    for page in ("index.html", "daily.html", "workbench.html", "loopback.html"):
        parser = AssetLinks()
        document = frontend / page
        check_path(document)
        parser.feed(document.read_text(encoding="utf-8"))
        require(parser.paths, f"No frontend assets referenced from {page}.")
        for path in parser.paths:
            require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", path), f"Expected a bundled asset in {page}.")
            asset = frontend / path
            check_path(asset)
            require(asset.is_file(), f"Missing bundled asset {path} in {page}.")
        checks[page] = parser.paths

    result = {
        "suite": "Baseline",
        "status": "passed",
        "scope": "public-build-manifests-and-frontend-assets",
        "version": versions["cargo"],
        "frontendAssets": checks,
        "referenceAudit": "optional, requires CCV_BASELINE_ROOT and the matching coverage and working copies",
    }
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Public baseline passed for v{versions['cargo']}: {len(checks)} bundled pages.")
    print(REPORT)


def verify_reference():
    for path in (PROJECT, COPIES, RUNTIME, REPORT):
        check_path(path)
    sources = read_baselines()
    copies = expected_copies(sources)
    copy_hashes = {}
    for source, expected in copies.items():
        path = COPIES / source.name
        check_path(path)
        actual = path.read_bytes()
        require(actual == expected.encode("utf-8"), f"工作副本的变更超出定稿指定范围：{path}")
        copy_hashes[path.name] = sha256(actual)

    diff_path = COPIES / "M0-工作副本.diff"
    check_path(diff_path)
    require(diff_path.read_bytes() == expected_diff(sources, copies).encode("utf-8"), "工作副本差异与实际修订不符")

    phases = plan_assignments(sources[PLAN_FILE])
    planned = Counter(item for ids in phases.values() for item in ids)
    require(len(planned) == 116 and set(planned.values()) == {1}, "阶段分配有遗漏或重号")

    matrix = csv_rows(sources, MATRIX_FILE)
    coverage = Counter(item["本机状态"] for item in matrix)
    require(coverage == Counter({"已操作": 18, "部分实测": 50, "可见": 33, "源码核对": 10,
                                 "本机阻断": 3, "待状态": 1, "版本阻断": 1}), "覆盖矩阵状态与基线不符")
    for label, ids in {
        "难度表": re.findall(rf"(?m)^\| ({FEATURE_ID}) \|", sources[DIFFICULTY_FILE]),
        "功能索引": re.findall(rf"(?m)^- \*\*({FEATURE_ID})\*\*", copies[INDEX_FILE]),
        "覆盖矩阵": [item["编号"] for item in matrix],
    }.items():
        actual = Counter(ids)
        require(actual == planned, f"{label}编号不一致：多出 {dict(actual - planned)}，缺少 {dict(planned - actual)}")

    controls = csv_rows(sources, CONTROLS_FILE)
    require(len(controls) == 822 and all(row["上游版本"] == "v0.9.3" and row["固定源码链接"]
                                        for row in controls), "参考控件清单与基线不符")
    require("全表 116 项" in sources[RECORD_FILE], "实机覆盖记录未声明 116 项")

    result = {
        "suite": "Baseline",
        "status": "passed",
        "verifiedAt": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "sourceSha256": {path.name: digest for path, digest in BASELINE_HASHES.items()},
        "workingCopySha256": copy_hashes,
        "diffSha256": sha256(diff_path.read_bytes()),
        "featureCount": len(planned),
        "phaseCounts": {phase: len(ids) for phase, ids in phases.items()},
        "phaseAssignments": phases,
        "referenceCoverageCounts": coverage,
        "referenceControlCount": len(controls),
        "escapedBackticksFixed": 374,
        "qta09ReferenceNote": BADGE_NOTE,
        "referenceLinkBase": str(AUDIT),
    }
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Baseline passed: {len(planned)} unique IDs, {list(PHASE_COUNTS.values())}")
    print(REPORT)


if __name__ == "__main__":
    if REFERENCE_REQUESTED:
        verify_reference()
    else:
        verify_public()
