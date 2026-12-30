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
)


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
