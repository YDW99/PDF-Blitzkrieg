"""Complete bidirectional build-input fingerprinting (includes meta.js and benchmark sources)."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fs_utils import assert_not_symlink_root, sha256_file

SCAN_DIRS = (
    "app/src",
    "core/src",
    "bridge/src",
    "benchmark/android",
    "userscript/src",
)

EXACT_FILES = (
    "build.gradle.kts",
    "settings.gradle.kts",
    "gradle.properties",
    "app/build.gradle.kts",
    "core/build.gradle.kts",
    "core/consumer-rules.pro",
    "bridge/build.gradle.kts",
    "benchmark/runner/build.gradle.kts",
    "userscript/package.json",
    "userscript/tsconfig.json",
    "userscript/scripts/build.mjs",
    "core/tools/visual_text_font_source.json",
    # #112: dependency lockfiles directly change resolved build/test classpaths (lockAllConfigurations).
    "app/gradle.lockfile",
    "core/gradle.lockfile",
    "bridge/gradle.lockfile",
    "benchmark/runner/gradle.lockfile",
    "benchmark/inspector/gradle.lockfile",
    # #131: npm lockfile and npm ci installed-tree hidden lock both bind the userscript dependency tree.
    "userscript/package-lock.json",
    "userscript/node_modules/.package-lock.json",
)


def check_node_modules_lock_consistency(repo: Path) -> dict:
    """Prove userscript/node_modules matches package-lock.json via npm ci's hidden lockfile.

    npm ci writes node_modules/.package-lock.json describing the installed tree. Every non-link,
    non-optional node_modules/ entry in package-lock.json must exist in the hidden lock with the
    same version (and integrity when present in both). Optional platform-specific packages may be
    legitimately skipped by npm on a given host and are excluded from the required set.
    """
    repo = Path(repo)
    lock_path = repo / "userscript/package-lock.json"
    hidden_path = repo / "userscript/node_modules/.package-lock.json"
    lock_bytes = lock_path.read_bytes()
    hidden_bytes = hidden_path.read_bytes()
    lock_pkgs = json.loads(lock_bytes.decode("utf-8")).get("packages", {})
    hidden_pkgs = json.loads(hidden_bytes.decode("utf-8")).get("packages", {})
    mismatches = []
    checked = 0
    for rel, meta in sorted(lock_pkgs.items()):
        if not rel or "node_modules/" not in rel:
            continue
        if not isinstance(meta, dict) or meta.get("link") or meta.get("optional"):
            continue
        checked += 1
        hmeta = hidden_pkgs.get(rel)
        if not isinstance(hmeta, dict):
            mismatches.append({"path": rel, "reason": "missing-in-hidden-lock"})
            continue
        if hmeta.get("version") != meta.get("version"):
            mismatches.append({
                "path": rel, "reason": "version-mismatch",
                "expected": meta.get("version"), "actual": hmeta.get("version"),
            })
        elif meta.get("integrity") and hmeta.get("integrity") and hmeta.get("integrity") != meta.get("integrity"):
            mismatches.append({"path": rel, "reason": "integrity-mismatch"})
        # #151: also verify the actual installed package directory and its package.json version,
        # not just the two lock metadata files (catches deleted package dirs or swapped package contents' version).
        pkg_json_path = repo / "userscript" / rel / "package.json"
        if not pkg_json_path.is_file():
            mismatches.append({"path": rel, "reason": "package-json-missing"})
        else:
            try:
                pkg_meta = json.loads(pkg_json_path.read_text(encoding="utf-8"))
                if pkg_meta.get("version") != meta.get("version"):
                    mismatches.append({
                        "path": rel, "reason": "installed-package-version-mismatch",
                        "expected": meta.get("version"), "actual": pkg_meta.get("version"),
                    })
            except Exception:
                mismatches.append({"path": rel, "reason": "package-json-unreadable"})
    return {
        "checked": not mismatches,
        "packagesChecked": checked,
        "mismatches": mismatches,
        "lockSha256": hashlib.sha256(lock_bytes).hexdigest(),
        "hiddenLockSha256": hashlib.sha256(hidden_bytes).hexdigest(),
    }


def collect_build_inputs(repo: Path) -> dict[str, str]:
    """Return sorted {relativePosixPath: sha256} for all compilation/packaging inputs.

    Rejects symlinks inside input roots so extra/masked Kotlin or resource files cannot hide.
    local.properties is intentionally excluded (per-workspace SDK pointer, not a compile input).
    """
    assert_not_symlink_root(repo, "repo")
    base = repo.resolve()
    found: dict[str, str] = {}
    for rel_dir in SCAN_DIRS:
        d = base / rel_dir
        if not d.exists():
            continue
        for p in sorted(d.rglob("*")):
            rel = p.relative_to(base).as_posix()
            if p.is_symlink():
                raise ValueError(f"Symlink inside build input root rejected: {p}")
            if p.is_file():
                found[rel] = sha256_file(p)
    for rel in EXACT_FILES:
        p = base / rel
        if p.is_symlink():
            raise ValueError(f"Symlink build config rejected: {p}")
        if p.is_file():
            found[rel] = sha256_file(p)
    return dict(sorted(found.items()))


def diff_manifests(expected: dict[str, str], actual: dict[str, str]) -> dict:
    exp_keys, act_keys = set(expected), set(actual)
    mismatched = sorted(k for k in exp_keys & act_keys if expected[k] != actual[k])
    only_expected = sorted(exp_keys - act_keys)
    only_actual = sorted(act_keys - exp_keys)
    return {
        "equal": not (mismatched or only_expected or only_actual),
        "count": len(actual),
        "onlyInExpected": only_expected,
        "onlyInActual": only_actual,
        "hashMismatches": mismatched,
    }


def aggregate_sha256(mapping: dict[str, str]) -> str:
    payload = json.dumps(dict(sorted(mapping.items())), separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()
