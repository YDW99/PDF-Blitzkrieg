#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Export resolved Gradle runtime dependency GAVs via resolutionResult into runtime-gavs.json.

Binds benchmark/v040/results/runtime-gavs.json to the actual debug/release runtime classpaths
of all Android modules. Uses a temporary Gradle init script (does not modify build.gradle.kts,
does not add repositories, and never declares task outputs so it cannot be skipped as UP-TO-DATE).
Re-run whenever build.gradle.kts or any gradle.lockfile changes, then re-run cve_scan.py and
security_audit.py to refresh runtimeGavsSha256 bindings.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

INIT_SCRIPT = r"""
import groovy.json.JsonOutput

gradle.rootProject { root ->
    root.tasks.register('exportRuntimeGavs') {
        doLast {
            def outPath = root.findProperty('exportGavsOut') ?: System.getenv('EXPORT_GAVS_OUT')
            if (!outPath) {
                throw new GradleException('exportGavsOut property is required')
            }
            def projectPaths = [':app', ':core', ':bridge', ':benchmark:runner', ':benchmark:inspector']
            def cfgNames = ['debugRuntimeClasspath', 'releaseRuntimeClasspath']
            def gavs = new TreeSet<String>()
            projectPaths.each { ppath ->
                def p = root.findProject(ppath)
                if (p == null) return
                cfgNames.each { cname ->
                    def cfg = p.configurations.findByName(cname)
                    if (cfg == null) return
                    // #150/#153: fail closed on ANY UnresolvedDependencyResult so an incomplete cache or
                    // offline resolution failure never produces an apparently complete runtime-gavs.json.
                    def unresolved = []
                    cfg.incoming.resolutionResult.allDependencies.each { depRes ->
                        if (depRes instanceof org.gradle.api.artifacts.result.UnresolvedDependencyResult) {
                            def reqStr = String.valueOf(depRes.requested)
                            def failMsg = depRes.failure?.message ?: 'unresolved'
                            unresolved.add("${reqStr} [${failMsg}]".toString())
                        }
                    }
                    if (!unresolved.isEmpty()) {
                        throw new GradleException("Unresolved runtime dependencies in ${ppath}:${cname} (${unresolved.size()}): " + unresolved.take(25).join('; '))
                    }
                    cfg.incoming.resolutionResult.allComponents.each { comp ->
                        def mv = comp.moduleVersion
                        if (mv != null && mv.group != null && mv.name != null && mv.version != null) {
                            gavs.add("${mv.group}:${mv.name}:${mv.version}".toString())
                        }
                    }
                }
            }
            def f = new File(outPath.toString())
            f.parentFile.mkdirs()
            f.setText(JsonOutput.prettyPrint(JsonOutput.toJson(new ArrayList<String>(gavs))) + '\n', 'UTF-8')
        }
    }
}
"""


def default_gradle_bin() -> str:
    env_bin = os.environ.get("GRADLE_BIN")
    if env_bin:
        return env_bin
    found = shutil.which("gradle")
    if found:
        return found
    fallback = Path("/root/.local/share/mise/installs/gradle/8.14/gradle-8.14.9/bin/gradle")
    return str(fallback) if fallback.is_file() else "gradle"


def export_runtime_gavs(
    repo: Path,
    out: Path,
    gradle_bin: str | None = None,
    offline: bool = True,
    timeout_s: float = 600.0,
) -> dict:
    repo = Path(repo).resolve()
    out = Path(out)
    if not out.is_absolute():
        out = (repo / out).resolve()
    gradle_bin = gradle_bin or default_gradle_bin()

    with tempfile.TemporaryDirectory(prefix="pdfb-export-gavs-") as td:
        td_path = Path(td)
        init_file = td_path / "export-runtime-gavs.gradle"
        init_file.write_text(INIT_SCRIPT, encoding="utf-8")
        raw_out = td_path / "runtime-gavs.raw.json"
        argv = [
            gradle_bin,
            "--no-daemon",
            "--no-parallel",
            "--max-workers=1",
            "--no-build-cache",
            "-I",
            str(init_file),
            f"-PexportGavsOut={raw_out}",
            "exportRuntimeGavs",
        ]
        if offline:
            argv.insert(1, "--offline")
        proc = subprocess.run(
            argv,
            cwd=str(repo),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=timeout_s,
            env=os.environ.copy(),
        )
        if proc.returncode != 0:
            tail = "\n".join(proc.stdout.splitlines()[-40:])
            raise RuntimeError(f"Gradle exportRuntimeGavs failed (exit {proc.returncode}):\n{tail}")
        if not raw_out.is_file():
            raise RuntimeError("Gradle exportRuntimeGavs succeeded but produced no JSON output")
        payload = json.loads(raw_out.read_text(encoding="utf-8"))

    if (
        not isinstance(payload, list)
        or not payload
        or not all(isinstance(g, str) and g.count(":") == 2 for g in payload)
        or payload != sorted(set(payload))
    ):
        raise RuntimeError("Exported runtime GAV payload is not a non-empty sorted unique 'g:a:v' string list")

    encoded = (json.dumps(payload, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out.with_name(out.name + f".tmp.{os.getpid()}")
    try:
        tmp_out.write_bytes(encoded)
        os.replace(tmp_out, out)
    finally:
        if tmp_out.exists():
            tmp_out.unlink()
    return {
        "out": str(out),
        "count": len(payload),
        "sha256": hashlib.sha256(encoded).hexdigest(),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parents[2]))
    parser.add_argument("--out", default=None, help="Default: <repo>/benchmark/v040/results/runtime-gavs.json")
    parser.add_argument("--gradle-bin", default=None)
    parser.add_argument("--online", action="store_true", help="Allow Gradle network access (default --offline)")
    parser.add_argument("--timeout", type=float, default=600.0)
    args = parser.parse_args(argv)
    repo = Path(args.repo).resolve()
    out = Path(args.out) if args.out else repo / "benchmark/v040/results/runtime-gavs.json"
    try:
        info = export_runtime_gavs(repo, out, args.gradle_bin, offline=not args.online, timeout_s=args.timeout)
    except Exception as exc:
        print(f"export_runtime_gavs FAILED: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(info, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
