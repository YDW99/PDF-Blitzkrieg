#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Real OSV CVE scan over locked Gradle (gradle.lockfile) and npm (package-lock.json) dependencies.

Never fabricates responses: any network/HTTP failure raises and exits non-zero without writing PASS.
Uses proxy (default http://127.0.0.1:18080) via stdlib urllib ProxyHandler with hard timeouts.

Exit codes:
- 0: scan completed (and `--fail-on-executable-vuln` gate passed if requested).
- 2: input/precondition error before any OSV network request (writes a non-clean `status="FAILED"`
    report JSON to `--out` with `cleanAllScopes=false`, `cleanRuntime=false`,
    `cleanExecutableScopes=false`), regardless of `--fail-on-executable-vuln`:
    - `NO_INPUT`: `--repo` does not exist / is not a directory, or no queryable dependencies were
      found in Gradle lockfiles and npm lock `node_modules/` entries.
    - `RUNTIME_GAVS_INVALID`: explicit `--runtime-gavs` path is missing, unreadable, not a JSON list,
      or list items are not GAV strings / {group,name,version} objects with string fields.
    - `RUNTIME_SCOPE_UNKNOWN`: Gradle lockfile Maven dependencies exist but `--runtime-gavs` was not
      provided (runtime scope cannot be proven; `runtimeScopeUnknown` is reported).
    - `LOCKFILE_INVALID`: lockfile could not be read/parsed.
    - `NPM_INTEGRITY_MISSING`: npm lock `node_modules/` entries missing sha512-/sha1- integrity.
- 1: OSV network/protocol failure during scanning (writes `status="FAILED"`, non-clean report; never PASS).
- 4: `--fail-on-executable-vuln` is set and vulnerabilities were found in `runtime` or `build-or-test` scope.

Scope labels (exact, auditable per entry via `configurations`):
- runtime: GAV confirmed in resolved Android debugRuntimeClasspath/releaseRuntimeClasspath via
  Gradle resolutionResult (--runtime-gavs JSON), or npm package with dev=false in all lockfiles.
- build-or-test: Maven GAV appearing in an executable/resolved configuration outside `_internal*`
  and `*DependenciesMetadata` (e.g. unit-test classpath) that is not a runtime GAV; ALSO npm packages
  with dev=true (`devDependencies`, recorded with `npmDev: true`) because build/test tools such as
  esbuild, typescript and puppeteer-core execute code on CI/developer machines. They are covered by
  `--fail-on-executable-vuln` and `cleanExecutableScopes`.
- metadata-or-internal-tooling: Maven GAV appearing ONLY in Gradle `_internal-*` test-platform
  configurations and/or POM-only `*DependenciesMetadata` configurations. These are NOT packaged
  into the APK and are NOT on JVM unit-test or App runtime classpaths. However, `_internal-*`
  (especially `_internal-unified-test-platform-*`) resolves UTP host plugins (e.g. host-retention,
  emulator-control) that CAN be loaded and executed by UTP host processes on the build machine/CI
  during instrumented test tasks (connectedAndroidTest). They are explicitly retained as residual
  risk EXCLUDED from the `--fail-on-executable-vuln` hard gate (policy B), disclosed per finding via
  `configurations` and summarized in report `excludedResidualRisk` (`includedInExecutableGate=false`,
  `mayExecuteOnHostInUtpTasks=true`).

`--runtime-gavs` JSON format: a JSON array of either `"group:name:version"` (or `"group:name@version"`)
strings, or objects `{"group": "...", "name": "...", "version": "..."}`. When omitted, it is only
accepted for repositories with no Gradle lockfile Maven dependencies (pure npm repositories, where
npm non-dev packages form `runtime`); otherwise the scan fails closed with `RUNTIME_SCOPE_UNKNOWN`.

SBOM `dependency-inventory.json` written via `--inventory-out` contains:
`generatedAt`, `npmLockIntegrityChecked`, `gradleLockFiles`, `npmLockFiles`, `lockFileSha256`,
`npmLockFileSha256`, `runtimeGavsSha256`, `runtimeGavsSource`, `dependencies` (list of
`{ecosystem, name, version, scope, sourceLocks}` sorted by `(ecosystem, name, version)`), and
`inventorySha256` = lowercase hex SHA-256 of `json.dumps(dependencies, sort_keys=True).encode("utf-8")`
(Python `json.dumps` defaults: `sort_keys=True`, `ensure_ascii=True`, separators `(", ", ": ")`).
OSV response hashes are stored in the `--out` scan report alongside the same lockfile/runtime hashes.
"""
import concurrent.futures
import datetime
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import urllib.request

OSV_BATCH_URL = "https://api.osv.dev/v1/querybatch"
OSV_VULN_URL = "https://api.osv.dev/v1/vulns/"
DEFAULT_PROXY = "http://127.0.0.1:18080"

EXECUTABLE_SCOPES = ("runtime", "build-or-test")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def inventory_sha256_hex(dependencies: list) -> str:
    return sha256_hex(json.dumps(dependencies, sort_keys=True).encode("utf-8"))


def _is_valid_gav_token(value) -> bool:
    if not isinstance(value, str) or not value or any(ch.isspace() for ch in value):
        return False
    return ":" not in value and "@" not in value


def parse_runtime_gavs_text(text: str) -> set[str]:
    """Parse and validate --runtime-gavs JSON content into internal 'group:name@version' keys.

    Raises ValueError on any malformed input (pure function, no file or network I/O).
    """
    data = json.loads(text)
    if not isinstance(data, list):
        raise ValueError("runtime GAVs JSON must be a list")
    out = set()
    for item in data:
        if isinstance(item, str):
            s = item.strip()
            if "@" in s:
                left, _, ver = s.partition("@")
                parts = left.split(":")
            else:
                parts = s.split(":")
                ver = parts[2] if len(parts) == 3 else ""
                parts = parts[:2]
            if len(parts) != 2 or not _is_valid_gav_token(parts[0]) or not _is_valid_gav_token(parts[1]) or not _is_valid_gav_token(ver):
                raise ValueError(f"invalid GAV string in runtime GAVs list: {item!r}")
            group, name = parts
            out.add(f"{group}:{name}@{ver}")
        elif isinstance(item, dict):
            group = item.get("group")
            name = item.get("name")
            ver = item.get("version")
            if not (_is_valid_gav_token(group) and _is_valid_gav_token(name) and _is_valid_gav_token(ver)):
                raise ValueError(f"invalid GAV object in runtime GAVs list: {item!r}")
            out.add(f"{group}:{name}@{ver}")
        else:
            raise ValueError(f"runtime GAVs list item must be a GAV string or object, got {type(item).__name__}")
    return out


def classify_dependency_scope(dep: dict, runtime_gavs: set[str] | None = None) -> str:
    """Pure function: classify one (raw or merged) dependency record into its scope label.

    No filesystem or network access. Accepts raw records (`cfgs`, `dev`) or merged records
    (`configurations`, `devFlags`).
    """
    runtime_gavs = runtime_gavs or set()
    eco = dep.get("ecosystem")
    if eco == "Maven":
        gav = f"{dep.get('name')}@{dep.get('version')}"
        cfgs = dep.get("cfgs") if "cfgs" in dep else dep.get("configurations", [])
        cfgs = list(cfgs or [])
        if gav in runtime_gavs:
            return "runtime"
        if cfgs and all(c.startswith("_internal") or c.endswith("DependenciesMetadata") for c in cfgs):
            return "metadata-or-internal-tooling"
        return "build-or-test"
    if eco == "npm":
        if "devFlags" in dep:
            flags = list(dep.get("devFlags") or [])
            is_dev = bool(flags) and all(flags)
        else:
            is_dev = bool(dep.get("dev", False))
        # npm devDependencies (esbuild, typescript, puppeteer-core, ...) execute during build/test.
        return "build-or-test" if is_dev else "runtime"
    raise ValueError(f"unsupported ecosystem: {eco!r}")


def merge_and_classify_dependencies(pkgs: list, runtime_gavs: set[str] | None = None) -> list:
    """Pure function: merge duplicate package entries across lockfiles and assign scopes."""
    merged = {}
    for p in pkgs:
        k = (p["ecosystem"], p["name"], p["version"])
        m = merged.setdefault(k, {
            "ecosystem": p["ecosystem"], "name": p["name"], "version": p["version"],
            "sourceLocks": set(), "configurations": set(), "devFlags": set(), "integrity": p.get("integrity"),
        })
        m["sourceLocks"].add(p["sourceLock"])
        if p["ecosystem"] == "Maven":
            m["configurations"].update(p["cfgs"])
        else:
            m["devFlags"].add(p["dev"])

    unique_pkgs = []
    for m in merged.values():
        m["scope"] = classify_dependency_scope(m, runtime_gavs)
        m["scopes"] = [m["scope"]]
        if m["ecosystem"] == "npm":
            m["npmDev"] = bool(m["devFlags"]) and all(m["devFlags"])
        m["sourceLocks"] = sorted(m["sourceLocks"])
        m["configurations"] = sorted(m["configurations"])
        m.pop("devFlags", None)
        unique_pkgs.append(m)
    unique_pkgs.sort(key=lambda x: (x["ecosystem"], x["name"], x["version"]))
    return unique_pkgs


def discover_lockfiles(repo: Path):
    """Single source of truth for supported Gradle and npm lockfile discovery (used by scan and audit)."""
    lock_files = sorted(
        set(repo.glob("*/gradle.lockfile"))
        | set(repo.glob("*/*/gradle.lockfile"))
        | set(repo.glob("gradle.lockfile"))
        | set(repo.glob("buildscript-gradle.lockfile"))
    )
    npm_locks = []
    for candidate in [repo / "userscript/package-lock.json", repo / "package-lock.json", repo / "benchmark/package-lock.json"]:
        if candidate.is_file():
            npm_locks.append(candidate)
    return lock_files, npm_locks


def build_excluded_residual_risk(findings: list | None = None) -> dict:
    """#104 policy B: explicit, machine-readable disclosure of gate-excluded _internal/metadata residual risk."""
    items = [f for f in (findings or []) if f.get("scope") == "metadata-or-internal-tooling"]
    internal_cfg = [f for f in items if any(str(c).startswith("_internal") for c in (f.get("configurations") or []))]
    pure_meta = [f for f in items if f.get("configurations") and all(str(c).endswith("DependenciesMetadata") for c in (f.get("configurations") or []))]
    return {
        "scope": "metadata-or-internal-tooling",
        "includedInExecutableGate": False,
        "packagedIntoApk": False,
        "mayExecuteOnHostInUtpTasks": True,
        "internalConfigurationPrefix": "_internal",
        "utpConfigurationPrefix": "_internal-unified-test-platform-",
        "residualFindingCount": len(items),
        "internalConfigFindingCount": len(internal_cfg),
        "pureMetadataConfigFindingCount": len(pure_meta),
        "note": (
            "Gradle _internal* / *DependenciesMetadata 残余未纳入 --fail-on-executable-vuln 硬门禁（策略 B：明确保留排除并醒目标注残余风险）。"
            "这些记录不打入 APK、不在 JVM 单测/App 类路径；但 _internal-*（尤其 _internal-unified-test-platform-*）会解析在仪器测试宿主进程"
            "加载执行的 UTP host plugins（如 host-retention/emulator-control），并非仅在元数据阶段出现，故如实列为不计入门禁的宿主可执行残余风险。"
        ),
    }


def collect_dependencies(repo: Path):
    pkgs = []
    lock_files, npm_locks = discover_lockfiles(repo)
    rel_locks = []
    lock_file_sha256 = {}
    for lf in lock_files:
        rel = str(lf.relative_to(repo))
        rel_locks.append(rel)
        # #75: read each lockfile once so parsed dependencies and recorded hash come from identical bytes.
        lf_bytes = lf.read_bytes()
        lock_file_sha256[rel] = sha256_hex(lf_bytes)
        for raw in lf_bytes.decode("utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            left, _, right = line.partition("=")
            parts = left.split(":")
            if len(parts) != 3:
                continue
            group, name, version = parts
            cfgs = [c for c in right.split(",") if c]
            pkgs.append({"ecosystem": "Maven", "name": f"{group}:{name}", "version": version, "cfgs": cfgs, "sourceLock": rel})

    npm_integrity_missing = []
    npm_total_entries = 0
    npm_lock_file_sha256 = {}
    for lock in npm_locks:
        rel_npm = str(lock.relative_to(repo))
        # #86: read npm lockfile once so parsed packages and recorded hash come from identical bytes.
        npm_bytes = lock.read_bytes()
        npm_lock_file_sha256[rel_npm] = sha256_hex(npm_bytes)
        data = json.loads(npm_bytes.decode("utf-8"))
        for key, entry in (data.get("packages") or {}).items():
            if not key or entry.get("link") or "node_modules/" not in key:
                continue
            name = entry.get("name") or key.split("node_modules/")[-1]
            version = entry.get("version")
            if not name or not version:
                continue
            npm_total_entries += 1
            integrity = entry.get("integrity", "")
            if not integrity.startswith(("sha512-", "sha1-")):
                npm_integrity_missing.append(f"{name}@{version}")
            pkgs.append({
                "ecosystem": "npm", "name": name, "version": version,
                "dev": bool(entry.get("dev", False)),
                "integrity": integrity,
                "sourceLock": rel_npm,
            })
    return pkgs, rel_locks, {"npmLockEntriesChecked": npm_total_entries, "missingIntegrity": npm_integrity_missing}, lock_file_sha256, npm_lock_file_sha256


def make_opener(proxy: str):
    return urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))


def post_json_with_retry(opener, url: str, payload: dict, timeout: float, retries: int = 4):
    body = json.dumps(payload).encode("utf-8")
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
            with opener.open(req, timeout=timeout) as resp:
                raw = resp.read()
                if resp.status != 200:
                    raise RuntimeError(f"OSV HTTP {resp.status}")
                return raw
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(2.0 * (attempt + 1))
    raise RuntimeError(f"OSV request failed after {retries} attempts ({url}): {last_err}")


def get_json_with_retry(url: str, proxy: str, timeout: float, retries: int = 4):
    last_err = None
    for attempt in range(retries):
        try:
            opener = make_opener(proxy)
            req = urllib.request.Request(url, method="GET")
            with opener.open(req, timeout=timeout) as resp:
                raw = resp.read()
                if resp.status != 200:
                    raise RuntimeError(f"OSV HTTP {resp.status}")
                return raw
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"OSV GET failed ({url}): {last_err}")


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _base_report(args, gradle_locks=None) -> dict:
    return {
        "scannedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "proxyUsed": args.proxy,
        "osvEndpoints": {"querybatch": OSV_BATCH_URL, "vulns": OSV_VULN_URL},
        "status": "COMPLETED",
        "cleanAllScopes": False,
        "cleanRuntime": False,
        "cleanExecutableScopes": False,
        "packageCounts": {"npmTotalEntries": 0, "uniqueQueriedPackages": 0, "mavenUnique": 0, "npmUnique": 0},
        "npmLockIntegrity": {"npmLockEntriesChecked": 0, "missingIntegrity": []},
        "gradleLockFiles": list(gradle_locks or []),
        "lockFileSha256": {},
        "npmLockFiles": [],
        "npmLockFileSha256": {},
        "excludedResidualRisk": build_excluded_residual_risk([]),
        "runtimeGavsSource": getattr(args, "runtime_gavs_source_value", None) or args.runtime_gavs or "unprovided",
        "runtimeGavsSha256": getattr(args, "runtime_gavs_sha256_value", ""),
        "batchResponseSha256": [],
        "vulnerabilityDetailSha256": [],
        "uniqueVulnerabilityCount": 0,
        "findingCount": 0,
        "findingsByScope": {},
        "runtimeFindingCount": 0,
        "executableFindingCount": 0,
        "findings": [],
    }


def _fail_early(args, error_code: str, message: str, exit_code: int = 2, gradle_locks=None, extra: dict | None = None) -> None:
    report = _base_report(args, gradle_locks=gradle_locks)
    report["status"] = "FAILED"
    report["errorCode"] = error_code
    report["error"] = message
    report["message"] = message
    if extra:
        report.update(extra)
    try:
        _write_json(Path(args.out), report)
    except Exception as write_exc:
        print(f"Failed to write error report to {args.out}: {write_exc}", file=sys.stderr)
    print(json.dumps({"status": "FAILED", "errorCode": error_code, "error": message, "cleanRuntime": False, "cleanExecutableScopes": False}, ensure_ascii=False), file=sys.stderr)
    sys.exit(exit_code)


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default="/workspace")
    parser.add_argument("--out", required=True)
    parser.add_argument("--inventory-out", default="")
    parser.add_argument("--runtime-gavs", default="",
                        help="JSON list of runtime Gradle GAV strings or {group,name,version} objects. Required whenever Gradle lockfile dependencies exist; missing file/invalid JSON fails closed.")
    parser.add_argument("--proxy", default=os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or DEFAULT_PROXY)
    parser.add_argument("--timeout", type=float, default=25.0)
    parser.add_argument("--fail-on-executable-vuln", action="store_true",
                        help="Exit non-zero (4) if any vulnerability is found in runtime or build-or-test scope (includes npm devDependencies such as esbuild/typescript/puppeteer-core). EXCLUDES metadata-or-internal-tooling residual risk (Gradle _internal/*DependenciesMetadata, which includes UTP host plugins executable on the test host; see report excludedResidualRisk). Input/scope errors always exit non-zero regardless of this flag.")
    args = parser.parse_args()

    repo = Path(args.repo)
    if not repo.is_dir():
        _fail_early(args, "NO_INPUT", f"Repository path does not exist or is not a directory: {args.repo}")

    runtime_gav_set = set()
    if args.runtime_gavs:
        # #87: relative --runtime-gavs always resolves against repo (same rule as security_audit.py),
        # never against process cwd; recorded source is repo-relative when inside repo, else absolute.
        rg_arg = Path(args.runtime_gavs)
        rg_path = rg_arg if rg_arg.is_absolute() else (repo / rg_arg)
        try:
            if not rg_path.is_file():
                raise ValueError(f"--runtime-gavs file does not exist: {rg_path}")
            rg_resolved = rg_path.resolve()
            try:
                args.runtime_gavs_source_value = rg_resolved.relative_to(repo.resolve()).as_posix()
            except ValueError:
                args.runtime_gavs_source_value = str(rg_resolved)
            rg_bytes = rg_path.read_bytes()
            args.runtime_gavs_sha256_value = sha256_hex(rg_bytes)
            rg_text = rg_bytes.decode("utf-8")
        except Exception as exc:
            _fail_early(args, "RUNTIME_GAVS_INVALID", f"Cannot read --runtime-gavs file: {exc}")
        try:
            runtime_gav_set = parse_runtime_gavs_text(rg_text)
        except Exception as exc:
            _fail_early(args, "RUNTIME_GAVS_INVALID", f"Invalid --runtime-gavs JSON content: {exc}")

    try:
        pkgs, gradle_locks, npm_integrity, lock_file_sha256, npm_lock_file_sha256 = collect_dependencies(repo)
    except Exception as exc:
        _fail_early(args, "LOCKFILE_INVALID", f"Failed to parse dependency lockfiles: {exc}")
    npm_lock_files = sorted(npm_lock_file_sha256.keys())

    if not pkgs:
        _fail_early(
            args, "NO_INPUT",
            "No queryable dependencies found in Gradle lockfiles or npm lock node_modules entries",
            gradle_locks=gradle_locks,
            extra={"npmLockIntegrity": npm_integrity},
        )

    has_gradle_deps = any(p["ecosystem"] == "Maven" for p in pkgs)
    if has_gradle_deps and not args.runtime_gavs:
        _fail_early(
            args, "RUNTIME_SCOPE_UNKNOWN",
            "runtimeScopeUnknown: Gradle lockfile dependencies exist but --runtime-gavs was not provided; runtime scope cannot be proven clean",
            gradle_locks=gradle_locks,
            extra={"npmLockIntegrity": npm_integrity, "runtimeScopeUnknown": True},
        )

    unique_pkgs = merge_and_classify_dependencies(pkgs, runtime_gav_set)

    if npm_integrity["missingIntegrity"]:
        _fail_early(
            args, "NPM_INTEGRITY_MISSING",
            f"npm lockfile entries missing integrity hash: {npm_integrity['missingIntegrity'][:20]}",
            gradle_locks=gradle_locks,
            extra={"npmLockIntegrity": npm_integrity},
        )

    try:
        opener = make_opener(args.proxy)
        batch_hashes = []
        queries = [{"version": p["version"], "package": {"name": p["name"], "ecosystem": p["ecosystem"]}} for p in unique_pkgs]
        vuln_ids_by_index = [[] for _ in unique_pkgs]
        seen_ids_by_index = [set() for _ in unique_pkgs]

        def extend_ids(index: int, vulns) -> None:
            for v in vulns or []:
                vid = v.get("id")
                if vid and vid not in seen_ids_by_index[index]:
                    seen_ids_by_index[index].add(vid)
                    vuln_ids_by_index[index].append(vid)

        batch_size = 400
        for start in range(0, len(queries), batch_size):
            chunk = queries[start:start + batch_size]
            raw = post_json_with_retry(opener, OSV_BATCH_URL, {"queries": chunk}, args.timeout)
            batch_hashes.append(sha256_hex(raw))
            data = json.loads(raw.decode("utf-8"))
            results = data.get("results", [])
            if len(results) != len(chunk):
                raise RuntimeError(f"OSV querybatch result length mismatch: {len(results)} != {len(chunk)}")
            for offset, item in enumerate(results):
                package_index = start + offset
                extend_ids(package_index, item.get("vulns") or [])
                # Comment #19: querybatch returns per-query next_page_token when a package has more
                # vulnerabilities than one page. Follow each token with the same single query plus
                # page_token and merge results; every raw page response is hash-bound in the report.
                token = item.get("next_page_token")
                pages_followed = 0
                while token:
                    pages_followed += 1
                    if pages_followed > 100:
                        raise RuntimeError(f"OSV querybatch pagination exceeded 100 pages for package index {package_index}")
                    page_query = dict(chunk[offset])
                    page_query["page_token"] = token
                    page_raw = post_json_with_retry(opener, OSV_BATCH_URL, {"queries": [page_query]}, args.timeout)
                    batch_hashes.append(sha256_hex(page_raw))
                    page_data = json.loads(page_raw.decode("utf-8"))
                    page_results = page_data.get("results", [])
                    if len(page_results) != 1:
                        raise RuntimeError(f"OSV querybatch page result length mismatch: {len(page_results)} != 1")
                    page_item = page_results[0]
                    extend_ids(package_index, page_item.get("vulns") or [])
                    token = page_item.get("next_page_token")

        all_ids = sorted({vid for ids in vuln_ids_by_index for vid in ids})
        details = {}

        def fetch_one(vid: str):
            raw = get_json_with_retry(OSV_VULN_URL + vid, args.proxy, min(args.timeout, 20.0))
            return vid, sha256_hex(raw), json.loads(raw.decode("utf-8"))

        detail_hashes = []
        if all_ids:
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
                for vid, h, obj in pool.map(fetch_one, all_ids):
                    details[vid] = obj
                    detail_hashes.append(h)
    except Exception as exc:
        _fail_early(
            args, "OSV_REQUEST_FAILED",
            f"OSV network/protocol error (scan incomplete, never reported clean): {exc}",
            exit_code=1,
            gradle_locks=gradle_locks,
            extra={"npmLockIntegrity": npm_integrity},
        )

    findings = []
    for p, ids in zip(unique_pkgs, vuln_ids_by_index):
        for vid in ids:
            info = details.get(vid, {})
            fixed = []
            for aff in info.get("affected") or []:
                pkg = (aff.get("package") or {}).get("name")
                if pkg and pkg != p["name"]:
                    continue
                for rng in aff.get("ranges") or []:
                    for ev in rng.get("events") or []:
                        fv = ev.get("fixed")
                        if fv and fv not in fixed:
                            fixed.append(fv)
            severity = (info.get("database_specific") or {}).get("severity", "")
            cvss = [s.get("score") for s in (info.get("severity") or []) if s.get("score")]
            findings.append({
                "ecosystem": p["ecosystem"], "package": p["name"], "version": p["version"],
                "scope": p["scope"], "scopes": p["scopes"], "sourceLocks": p["sourceLocks"],
                "configurations": p["configurations"],
                "vulnId": vid, "aliases": info.get("aliases") or [], "summary": info.get("summary") or "",
                "severity": severity or cvss, "fixedVersions": fixed,
            })

    scope_counts = {}
    for f in findings:
        scope_counts[f["scope"]] = scope_counts.get(f["scope"], 0) + 1
    executable_findings = [f for f in findings if f["scope"] in EXECUTABLE_SCOPES]
    runtime_findings = [f for f in findings if f["scope"] == "runtime"]

    report = _base_report(args, gradle_locks=gradle_locks)
    report.update({
        "status": "COMPLETED",
        "cleanAllScopes": len(findings) == 0,
        "cleanRuntime": len(runtime_findings) == 0,
        "cleanExecutableScopes": len(executable_findings) == 0,
        "packageCounts": {
            "npmTotalEntries": npm_integrity["npmLockEntriesChecked"],
            "uniqueQueriedPackages": len(unique_pkgs),
            "mavenUnique": sum(1 for p in unique_pkgs if p["ecosystem"] == "Maven"),
            "npmUnique": sum(1 for p in unique_pkgs if p["ecosystem"] == "npm"),
        },
        "npmLockIntegrity": npm_integrity,
        "lockFileSha256": lock_file_sha256,
        "npmLockFiles": npm_lock_files,
        "npmLockFileSha256": npm_lock_file_sha256,
        "excludedResidualRisk": build_excluded_residual_risk(findings),
        "batchResponseSha256": batch_hashes,
        "vulnerabilityDetailSha256": sorted(detail_hashes),
        "uniqueVulnerabilityCount": len(all_ids),
        "findingCount": len(findings),
        "findingsByScope": scope_counts,
        "runtimeFindingCount": len(runtime_findings),
        "executableFindingCount": len(executable_findings),
        "findings": findings,
    })
    _write_json(Path(args.out), report)

    if args.inventory_out:
        inv_pkgs = [{k: p[k] for k in ("ecosystem", "name", "version", "scope", "sourceLocks")} for p in unique_pkgs]
        inv = {
            "generatedAt": report["scannedAt"],
            "npmLockIntegrityChecked": True,
            "gradleLockFiles": gradle_locks,
            "npmLockFiles": npm_lock_files,
            "lockFileSha256": lock_file_sha256,
            "npmLockFileSha256": npm_lock_file_sha256,
            "runtimeGavsSha256": report["runtimeGavsSha256"],
            "runtimeGavsSource": report["runtimeGavsSource"],
            "dependencies": inv_pkgs,
            "inventorySha256": inventory_sha256_hex(inv_pkgs),
        }
        _write_json(Path(args.inventory_out), inv)

    print(json.dumps({
        "status": "COMPLETED", "cleanRuntime": report["cleanRuntime"],
        "cleanExecutableScopes": report["cleanExecutableScopes"],
        "packageCounts": report["packageCounts"], "findingCount": report["findingCount"],
        "findingsByScope": scope_counts,
    }, ensure_ascii=False))
    if args.fail_on_executable_vuln and executable_findings:
        sys.exit(4)


if __name__ == "__main__":
    main()
