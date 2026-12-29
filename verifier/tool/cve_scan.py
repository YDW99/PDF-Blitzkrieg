#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Real OSV CVE scan over locked Gradle (gradle.lockfile) and npm (package-lock.json) dependencies.

Never fabricates responses: any network/HTTP failure raises and exits non-zero without writing PASS.
Uses proxy (default http://127.0.0.1:18080) via stdlib urllib ProxyHandler with hard timeouts.

Scope labels (exact, auditable per entry via `configurations`):
- runtime: GAV confirmed in resolved Android debugRuntimeClasspath/releaseRuntimeClasspath via
  Gradle resolutionResult (--runtime-gavs JSON), or npm package with dev=false.
- build-or-test: Maven GAV appearing in an executable/resolved configuration outside `_internal*`
  and `*DependenciesMetadata` (e.g. unit-test classpath) that is not a runtime GAV.
- metadata-or-internal-tooling: Maven GAV appearing ONLY in Gradle `_internal-*` test-platform
  configurations and/or POM-only `*DependenciesMetadata` configurations (never packaged in APK and
  never loaded as classes by JVM unit tests or the app).
- dev: npm devDependencies (never bundled into the userscript or APK).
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


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def collect_dependencies(repo: Path):
    pkgs = []
    lock_files = sorted(
        set(repo.glob("*/gradle.lockfile"))
        | set(repo.glob("*/*/gradle.lockfile"))
        | set(repo.glob("gradle.lockfile"))
        | set(repo.glob("buildscript-gradle.lockfile"))
    )
    rel_locks = []
    for lf in lock_files:
        rel = str(lf.relative_to(repo))
        rel_locks.append(rel)
        for raw in lf.read_text(encoding="utf-8").splitlines():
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

    npm_locks = []
    for candidate in [repo / "userscript/package-lock.json", repo / "package-lock.json", repo / "benchmark/package-lock.json"]:
        if candidate.is_file():
            npm_locks.append(candidate)

    npm_integrity_missing = []
    npm_total_entries = 0
    for lock in npm_locks:
        data = json.loads(lock.read_text(encoding="utf-8"))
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
                "sourceLock": str(lock.relative_to(repo)),
            })
    return pkgs, rel_locks, {"npmLockEntriesChecked": npm_total_entries, "missingIntegrity": npm_integrity_missing}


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


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default="/workspace")
    parser.add_argument("--out", required=True)
    parser.add_argument("--inventory-out", default="")
    parser.add_argument("--runtime-gavs", default="")
    parser.add_argument("--proxy", default=os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or DEFAULT_PROXY)
    parser.add_argument("--timeout", type=float, default=25.0)
    parser.add_argument("--fail-on-executable-vuln", action="store_true",
                        help="Exit non-zero if any vulnerability is found in runtime or build-or-test scope (excludes metadata-only and Gradle _internal tooling)")
    args = parser.parse_args()

    repo = Path(args.repo)
    pkgs, gradle_locks, npm_integrity = collect_dependencies(repo)
    runtime_gav_set = set()
    if args.runtime_gavs and Path(args.runtime_gavs).is_file():
        rg = json.loads(Path(args.runtime_gavs).read_text(encoding="utf-8"))
        for item in rg:
            runtime_gav_set.add(f"{item['group']}:{item['name']}@{item['version']}")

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
        if m["ecosystem"] == "Maven":
            gav = f"{m['name']}@{m['version']}"
            if gav in runtime_gav_set:
                scope = "runtime"
            elif m["configurations"] and all(c.startswith("_internal") or c.endswith("DependenciesMetadata") for c in m["configurations"]):
                scope = "metadata-or-internal-tooling"
            else:
                scope = "build-or-test"
            m["scope"] = scope
        else:
            m["scope"] = "dev" if all(m["devFlags"]) and m["devFlags"] else "runtime"
        m["sourceLocks"] = sorted(m["sourceLocks"])
        m["configurations"] = sorted(m["configurations"])
        m["scopes"] = [m["scope"]]
        m.pop("devFlags", None)
        unique_pkgs.append(m)
    unique_pkgs.sort(key=lambda x: (x["ecosystem"], x["name"], x["version"]))

    if npm_integrity["missingIntegrity"]:
        raise SystemExit(f"npm lockfile entries missing integrity hash: {npm_integrity['missingIntegrity'][:20]}")

    opener = make_opener(args.proxy)
    batch_hashes = []
    queries = [{"version": p["version"], "package": {"name": p["name"], "ecosystem": p["ecosystem"]}} for p in unique_pkgs]
    vuln_ids_by_index = [[] for _ in unique_pkgs]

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
            vulns = item.get("vulns") or []
            vuln_ids_by_index[start + offset] = [v.get("id") for v in vulns if v.get("id")]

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
    executable_findings = [f for f in findings if f["scope"] in ("runtime", "build-or-test")]
    runtime_findings = [f for f in findings if f["scope"] == "runtime"]

    report = {
        "scannedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "proxyUsed": args.proxy,
        "osvEndpoints": {"querybatch": OSV_BATCH_URL, "vulns": OSV_VULN_URL},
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
        "gradleLockFiles": gradle_locks,
        "lockFileSha256": {rel: sha256_hex((repo / rel).read_bytes()) for rel in gradle_locks},
        "runtimeGavsSource": args.runtime_gavs or "unprovided",
        "batchResponseSha256": batch_hashes,
        "vulnerabilityDetailSha256": sorted(detail_hashes),
        "uniqueVulnerabilityCount": len(all_ids),
        "findingCount": len(findings),
        "findingsByScope": scope_counts,
        "runtimeFindingCount": len(runtime_findings),
        "executableFindingCount": len(executable_findings),
        "findings": findings,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.inventory_out:
        inv_pkgs = [{k: p[k] for k in ("ecosystem", "name", "version", "scope", "sourceLocks")} for p in unique_pkgs]
        inv = {
            "generatedAt": report["scannedAt"],
            "npmLockIntegrityChecked": True,
            "gradleLockFiles": gradle_locks,
            "dependencies": inv_pkgs,
            "inventorySha256": sha256_hex(json.dumps(inv_pkgs, sort_keys=True).encode("utf-8")),
        }
        inv_path = Path(args.inventory_out)
        inv_path.parent.mkdir(parents=True, exist_ok=True)
        inv_path.write_text(json.dumps(inv, ensure_ascii=False, indent=2), encoding="utf-8")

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
