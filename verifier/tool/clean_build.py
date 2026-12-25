#!/usr/bin/env python3
"""Clean isolated build orchestrator producing a machine-verifiable build-result.json.

Safety properties:
- Exclusive fcntl flock (no 'ps | grep' guessing, no killing idle daemons).
- Fresh non-FUSE /tmp workspace; never reuses a dirty staging directory.
- Symlink root checks on repo/sdk/platform/staging before any resolve().
- Separate Gradle `clean` invocation from build/test invocation with --no-build-cache.
- npm typecheck + test + build run from clean snapshot; bidirectional input manifest computed
  AFTER script build so meta.js/src/raw are all covered and synced back to repo raw.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fingerprint import collect_build_inputs, diff_manifests
from fs_utils import atomic_write_json, exclusive_file_lock, sha256_file
from process_utils import run_command, utc_now_iso

DEFAULT_TASKS = [
    ":app:assembleDebug",
    ":core:testDebugUnitTest",
    ":bridge:testDebugUnitTest",
    ":app:testDebugUnitTest",
    ":core:assembleDebugAndroidTest",
    ":app:assembleDebugAndroidTest",
    ":benchmark:runner:assembleDebug",
]

MODULE_TEST_RESULT_DIRS = {
    "core": "core/build/test-results/testDebugUnitTest",
    "bridge": "bridge/build/test-results/testDebugUnitTest",
    "app": "app/build/test-results/testDebugUnitTest",
}


def atomic_copy_bytes(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(dst.parent), prefix=f".{dst.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as out, open(src, "rb") as inp:
            shutil.copyfileobj(inp, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, dst)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def assert_clean_platform_sdk(sdk: Path) -> None:
    platforms = sdk / "platforms"
    if platforms.is_symlink() or not platforms.is_dir():
        raise ValueError(f"SDK platforms directory missing or symlink: {platforms}")
    sdk_entries = [p for p in platforms.iterdir() if p.name.startswith("android-")]
    if not sdk_entries:
        raise FileNotFoundError(f"No android-* platform inside {platforms}")
    for entry in sdk_entries:
        if entry.is_symlink() or not entry.is_dir():
            raise ValueError(f"Platform directory is a symlink or invalid: {entry}")


def write_run_receipt(runs_dir: Path, run_id: str, argv: list[str], result: dict, start_iso: str, end_iso: str) -> dict:
    log_path = runs_dir / f"{run_id}.log"
    exit_path = runs_dir / f"{run_id}.exit"
    text = (
        f"UTC start: {start_iso}\n"
        f"COMMAND: {' '.join(argv)}\n"
        f"{result.get('stdout', '')}\n{result.get('stderr', '')}\n"
        f"UTC end: {end_iso}\n"
        f"EXIT_CODE={result['exitCode']}\n"
    )
    # Refuse if another run somehow created these paths concurrently.
    if log_path.exists() or exit_path.exists():
        raise FileExistsError(f"Run receipt already exists and will not be overwritten: {run_id}")
    atomic_write_bytes(log_path, text.encode("utf-8"))
    atomic_write_bytes(exit_path, f"{result['exitCode']}\n".encode("ascii"))
    return {
        "path": str(log_path), "exitPath": str(exit_path), "sha256": sha256_file(log_path),
        "exitCode": result["exitCode"], "timedOut": result["timedOut"],
        "startUtc": start_iso, "endUtc": end_iso, "durationMs": result["durationMs"],
    }


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def collect_xml_manifest(ws: Path) -> tuple[dict, dict]:
    manifest = {}
    summary = {}
    for module, rel_dir in MODULE_TEST_RESULT_DIRS.items():
        d = ws / rel_dir
        files = sorted(d.glob("*.xml")) if d.is_dir() else []
        tests = failures = errors = skipped = 0
        for f in files:
            rel_ws = f.relative_to(ws).as_posix()
            manifest[rel_ws] = sha256_file(f)
            root = ET.parse(f).getroot()
            suites = [root] if root.tag == "testsuite" else list(root.findall("testsuite"))
            for s in suites:
                tests += int(s.attrib.get("tests", 0))
                failures += int(s.attrib.get("failures", 0))
                errors += int(s.attrib.get("errors", 0))
                skipped += int(s.attrib.get("skipped", 0))
        summary[module] = {"xmlFiles": len(files), "tests": tests, "failures": failures, "errors": errors, "skipped": skipped}
    return manifest, summary


def main() -> int:
    default_repo = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=default_repo)
    parser.add_argument("--ws", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="Path to write build-result.json")
    parser.add_argument("--jdk", type=Path, default=Path("/tmp/toolchain/jdk17"))
    parser.add_argument("--sdk", type=Path, default=Path("/tmp/toolchain/sdk"))
    parser.add_argument("--runs-dir", type=Path, default=None)
    parser.add_argument("--run-id-prefix", default=None)
    parser.add_argument("--tasks", nargs="+", default=DEFAULT_TASKS)
    parser.add_argument("--online", action="store_true", help="Allow network dependency resolution (default uses --offline from shared cache)")
    args = parser.parse_args()

    repo = args.repo
    ws = args.ws
    if repo.is_symlink() or not (repo / "settings.gradle.kts").is_file():
        print("repo missing settings.gradle.kts or is symlink", file=sys.stderr)
        return 2
    resolved_repo = repo.resolve()
    if ws.is_symlink():
        print("ws must not be a symlink", file=sys.stderr)
        return 2
    if ws.exists() and (not ws.is_dir() or any(ws.iterdir())):
        print(f"ws must be non-existent or an empty directory: {ws}", file=sys.stderr)
        return 2
    resolved_ws_parent = ws.resolve().parent
    if resolved_ws_parent == resolved_repo or resolved_repo in resolved_ws_parent.parents:
        print("ws must be outside the source repository (use /tmp)", file=sys.stderr)
        return 2

    for required_bin in ("java", "javac", "jlink"):
        if not (args.jdk / "bin" / required_bin).is_file():
            print(f"JDK missing bin/{required_bin} under {args.jdk}", file=sys.stderr)
            return 2
    try:
        assert_clean_platform_sdk(args.sdk)
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 2

    runs_dir = args.runs_dir.resolve() if args.runs_dir else None
    prefix = args.run_id_prefix or f"clean-build-{int(time.time())}"

    with exclusive_file_lock(Path("/tmp/toolchain/gradle-global.lock"), timeout_s=1200):
        t_start = time.monotonic()
        start_iso = utc_now_iso()
        ws.mkdir(parents=True, exist_ok=True)
        ignore = shutil.ignore_patterns(
            "node_modules", "build", ".gradle", ".git", ".playwright-cli", "runs", "__pycache__", ".build",
        )
        # Copy regular files excluding large/historical ephemeral dirs.
        for item in sorted(resolved_repo.iterdir()):
            if item.name in ("node_modules", "build", ".gradle", ".git", ".playwright-cli", "local.properties"):
                continue
            dest = ws / item.name
            if item.is_symlink():
                print(f"Refusing symlink in repository root: {item}", file=sys.stderr)
                return 2
            if item.is_dir():
                if item.name == "verifier":
                    dest.mkdir(parents=True, exist_ok=True)
                    for sub in sorted(item.iterdir()):
                        if sub.name == "runs":
                            continue
                        if sub.is_dir():
                            shutil.copytree(sub, dest / sub.name, ignore=ignore, dirs_exist_ok=True)
                        else:
                            shutil.copy2(sub, dest / sub.name)
                elif item.name in ("userscript",):
                    shutil.copytree(item, dest, ignore=ignore, dirs_exist_ok=True)
                elif item.name == "benchmark":
                    shutil.copytree(item, dest, ignore=ignore, dirs_exist_ok=True)
                else:
                    shutil.copytree(item, dest, ignore=ignore, dirs_exist_ok=True)
            elif item.is_file():
                shutil.copy2(item, dest)
        (ws / "local.properties").write_text(f"sdk.dir={args.sdk.resolve()}\n", encoding="utf-8")

        # Real copy of node_modules (never symlinked where npm scripts can run).
        src_nm = resolved_repo / "userscript" / "node_modules"
        if src_nm.is_dir():
            shutil.copytree(src_nm, ws / "userscript" / "node_modules", dirs_exist_ok=True)
            # FUSE materializes symlinked .bin shims into plain files whose relative require paths
            # break outside package dirs. Rebuild real symlinks from each package.json bin field.
            nm_dir = ws / "userscript" / "node_modules"
            bin_dir = nm_dir / ".bin"
            bin_dir.mkdir(parents=True, exist_ok=True)
            import json as _json
            for pkg_json in list(nm_dir.glob("*/package.json")) + list(nm_dir.glob("@*/*/package.json")):
                try:
                    meta = _json.loads(pkg_json.read_text(encoding="utf-8"))
                except Exception:
                    continue
                bins = meta.get("bin")
                if isinstance(bins, str):
                    bins = {pkg_json.parent.name.split("/")[-1]: bins}
                if isinstance(bins, dict):
                    for bname, brel in bins.items():
                        target_file = pkg_json.parent / brel
                        if target_file.is_file():
                            link_path = bin_dir / bname
                            if link_path.exists() or link_path.is_symlink():
                                link_path.unlink()
                            rel_target = os.path.relpath(target_file, bin_dir)
                            os.symlink(rel_target, link_path)
            # Ensure package bin entry scripts are executable
            for p in nm_dir.glob("*/bin/*.js"):
                p.chmod(p.stat().st_mode | 0o111)

        log_dir = ws / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ)
        env["JAVA_HOME"] = str(args.jdk.resolve())
        env["ANDROID_HOME"] = str(args.sdk.resolve())
        env["ANDROID_SDK_ROOT"] = str(args.sdk.resolve())
        env["GRADLE_USER_HOME"] = "/tmp/toolchain/gradle-home"
        env["PATH"] = f"{args.jdk.resolve()}/bin:{env.get('PATH', '')}"

        steps = []

        def run_step(name: str, argv: list[str], cwd: Path, timeout_s: float) -> dict:
            r_start = utc_now_iso()
            res = run_command(argv, cwd=cwd, env=env, timeout_s=timeout_s)
            r_end = utc_now_iso()
            step_info = {
                "name": name, "argv": argv, "cwd": str(cwd), "exitCode": res["exitCode"],
                "timedOut": res["timedOut"], "startException": res["startException"],
                "startUtc": r_start, "endUtc": r_end, "durationMs": res["durationMs"],
            }
            ws_log = log_dir / f"{name}.log"
            body = (
                f"UTC start: {r_start}\nCOMMAND: {' '.join(argv)}\n"
                f"{res.get('stdout', '')}\n{res.get('stderr', '')}\n"
                f"UTC end: {r_end}\nEXIT_CODE={res['exitCode']}\n"
            ).encode("utf-8")
            atomic_write_bytes(ws_log, body)
            step_info["wsLogPath"] = str(ws_log)
            step_info["wsLogSha256"] = sha256_file(ws_log)
            if runs_dir is not None:
                run_id = f"{prefix}-{name}"
                receipt = write_run_receipt(runs_dir, run_id, argv, res, r_start, r_end)
                step_info["durableLogPath"] = receipt["path"]
                step_info["durableExitPath"] = receipt["exitPath"]
                step_info["logPath"] = receipt["path"]
                step_info["logSha256"] = receipt["sha256"]
            else:
                step_info["logPath"] = str(ws_log)
                step_info["logSha256"] = step_info["wsLogSha256"]
            steps.append(step_info)
            return step_info

        us_dir = ws / "userscript"
        tsc_step = run_step("userscript-typecheck", ["npm", "run", "typecheck"], us_dir, 240)
        test_step = run_step("userscript-test", ["npm", "test"], us_dir, 300)
        build_script_step = run_step("userscript-build", ["npm", "run", "build"], us_dir, 180)

        ws_dist = ws / "userscript" / "dist"
        dist_entries = sorted(p.name for p in ws_dist.iterdir() if p.is_file()) if ws_dist.is_dir() else []
        ws_formal_script = ws_dist / "Blitzkrieg-Extractor.user.js"
        ws_raw_script = ws / "app" / "src" / "main" / "res" / "raw" / "blitzkrieg_extractor_user.js"
        script_build_ok = (
            tsc_step["exitCode"] == 0 and test_step["exitCode"] == 0 and build_script_step["exitCode"] == 0
            and ws_formal_script.is_file() and ws_raw_script.is_file()
            and sha256_file(ws_formal_script) == sha256_file(ws_raw_script)
            and dist_entries == ["Blitzkrieg-Extractor.user.js"]
        )
        if script_build_ok:
            atomic_copy_bytes(ws_raw_script, resolved_repo / "app" / "src" / "main" / "res" / "raw" / "blitzkrieg_extractor_user.js")

        pre_manifest = collect_build_inputs(ws)
        repo_manifest_pre = collect_build_inputs(resolved_repo)
        parity_pre = diff_manifests(pre_manifest, repo_manifest_pre)

        gradle_bin = "/tmp/toolchain/gradle-8.9/bin/gradle"
        if not Path(gradle_bin).is_file():
            gradle_bin = shutil.which("gradle") or "gradle"

        clean_inv_step = None
        build_inv_step = None
        if script_build_ok and parity_pre["equal"]:
            offline_flag = [] if args.online else ["--offline"]
            clean_argv = [gradle_bin, *offline_flag, "--no-daemon", "--no-parallel", "--max-workers=1", "clean"]
            clean_inv_step = run_step("gradle-clean", clean_argv, ws, 600)
            build_argv = [gradle_bin, *offline_flag, "--no-daemon", "--no-parallel", "--max-workers=1", "--no-build-cache"] + list(args.tasks)
            build_inv_step = run_step("gradle-build-and-unit-tests", build_argv, ws, 1800)

        post_manifest = collect_build_inputs(ws)
        repo_manifest_post = collect_build_inputs(resolved_repo)
        ws_vs_manifest = diff_manifests(pre_manifest, post_manifest)
        repo_vs_manifest = diff_manifests(pre_manifest, repo_manifest_post)

        xml_manifest, xml_summary = collect_xml_manifest(ws)
        apk_path = ws / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
        apk_info = None
        if apk_path.is_file():
            apk_info = {"path": str(apk_path), "bytes": apk_path.stat().st_size, "sha256": sha256_file(apk_path)}

        gradle_ok = (
            clean_inv_step is not None and clean_inv_step["exitCode"] == 0
            and build_inv_step is not None and build_inv_step["exitCode"] == 0
        )
        overall_ok = (
            script_build_ok and parity_pre["equal"] and ws_vs_manifest["equal"] and repo_vs_manifest["equal"]
            and gradle_ok and apk_info is not None
        )

        result = {
            "format": 1,
            "createdUtc": start_iso,
            "finishedUtc": utc_now_iso(),
            "durationMs": int((time.monotonic() - t_start) * 1000),
            "repo": str(resolved_repo),
            "ws": str(ws.resolve()),
            "jdk": str(args.jdk.resolve()),
            "sdk": str(args.sdk.resolve()),
            "scriptBuild": {
                "ok": script_build_ok,
                "distEntries": dist_entries,
                "distOnlyFormalScript": dist_entries == ["Blitzkrieg-Extractor.user.js"],
                "scriptSha256": sha256_file(ws_formal_script) if ws_formal_script.is_file() else None,
                "scriptBytes": ws_formal_script.stat().st_size if ws_formal_script.is_file() else None,
                "typecheckStep": tsc_step, "testStep": test_step, "buildStep": build_script_step,
            },
            "inputManifest": pre_manifest,
            "inputCount": len(pre_manifest),
            "parityAtStart": parity_pre,
            "inputsUnchangedDuringBuild": ws_vs_manifest,
            "repoVsWsAtEnd": repo_vs_manifest,
            "cleanInvocation": clean_inv_step,
            "buildInvocation": build_inv_step,
            "gradleOk": gradle_ok,
            "unitTestXmlManifest": xml_manifest,
            "unitTestSummary": xml_summary,
            "apk": apk_info,
            "localOk": overall_ok,
        }
        atomic_write_json(args.out, result)
        if args.out.resolve().parent != ws.resolve():
            atomic_write_json(ws / "build-result.json", result)
        print(f"clean_build localOk={overall_ok} scriptOk={script_build_ok} gradleOk={gradle_ok} apk={apk_info['path'] if apk_info else None}")
        return 0 if overall_ok else 1


if __name__ == "__main__":
    sys.exit(main())
