#!/usr/bin/env python3
"""Strict remote sync readback verifier for a future GitHub push (does not contact GitHub itself).

Fixes historical check_github_readback.py limitations:
- Verifies BOTH mainRepo and publicRepo, and requires ALL files read back at ONE target commit
  (no mix of commits across partial incremental pushes).
- Verifies protected invariants (117 exact blob/size, dependabot ref unchanged, sync-payload
  unchanged where applicable) and forbidden root files (local.properties, *.apk, scratch, etc.).
- Verifies public README references the exact published script commit (not an older commit).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path


def check_remote_sync(expected: dict, actual: dict) -> dict:
    failures: list[str] = []

    # 1. Main repository full coverage & single commit readback.
    main_exp = expected.get("mainRepo")
    main_act = actual.get("mainRepo")
    if not isinstance(main_exp, dict) or not isinstance(main_act, dict):
        failures.append("mainRepo section missing from expected or actual")
    else:
        target_commit = main_exp.get("targetCommit")
        actual_head = main_act.get("branchHead")
        if not target_commit or actual_head != target_commit:
            failures.append(f"main repository branchHead {actual_head} != targetCommit {target_commit}")
        files_exp = main_exp.get("files") or {}
        files_act = main_act.get("files") or {}
        required_paths = set(files_exp) | set((main_exp.get("invariants") or {}).keys())
        for path in sorted(required_paths):
            if path not in files_act:
                failures.append(f"missing main repository readback entry: {path}")
        for path, exp in files_exp.items():
            got = files_act.get(path)
            if got is None:
                continue
            if got.get("sha") != exp.get("gitBlob") or int(got.get("size", -1)) != int(exp.get("size", -2)):
                failures.append(f"main repository blob/size mismatch: {path}")
            if got.get("commit") != target_commit:
                failures.append(f"main repository file {path} read from commit {got.get('commit')} != {target_commit}")
        for path, inv in (main_exp.get("invariants") or {}).items():
            got = files_act.get(path)
            if got and (got.get("sha") != inv.get("gitBlob") or int(got.get("size", -1)) != int(inv.get("size", -2))):
                failures.append(f"protected invariant changed on remote: {path}")

        # Forbidden files absent on remote root tree.
        forbidden_exact = set((main_exp.get("forbiddenPaths") or []))
        remote_paths = set(main_act.get("rootTreePaths") or [])
        for p in sorted(forbidden_exact & remote_paths):
            failures.append(f"forbidden path present on remote: {p}")
        for p in sorted(remote_paths):
            if p.endswith(".apk") and "/" not in p:
                failures.append(f"root APK present on remote: {p}")

    # 2. Protected branch refs unchanged.
    for name, expected_sha in (expected.get("protectedRefs") or {}).items():
        actual_sha = (actual.get("refs") or {}).get(name)
        if actual_sha != expected_sha:
            failures.append(f"protected ref {name} changed: {actual_sha} != {expected_sha}")

    # 3. Public repo fixed commit and README pointer match.
    pub_exp = expected.get("publicRepo")
    pub_act = actual.get("publicRepo")
    if not isinstance(pub_exp, dict) or not isinstance(pub_act, dict):
        failures.append("publicRepo section missing from expected or actual")
    else:
        script_commit = pub_exp.get("scriptCommit")
        script_path = pub_exp.get("scriptPath")
        script_entry = (pub_act.get("files") or {}).get(script_path)
        if not script_entry or script_entry.get("commit") != script_commit or script_entry.get("sha") != pub_exp.get("gitBlob"):
            failures.append("public script readback does not match fixed scriptCommit/blob")
        readme_commit = pub_exp.get("readmeCommit")
        if pub_act.get("branchHead") != readme_commit:
            failures.append(f"public branchHead {pub_act.get('branchHead')} != readmeCommit {readme_commit}")
        readme_text = pub_act.get("readmeText") or ""
        if script_commit and script_commit not in readme_text:
            failures.append("public README does not reference exact scriptCommit")

    return {"ok": not failures, "failures": failures, "checkedMainFiles": len(((expected.get("mainRepo") or {}).get("files") or {}))}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", type=Path, required=True)
    parser.add_argument("--actual", type=Path, required=True)
    args = parser.parse_args()
    expected = json.loads(args.expected.read_text(encoding="utf-8"))
    actual = json.loads(args.actual.read_text(encoding="utf-8"))
    result = check_remote_sync(expected, actual)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())