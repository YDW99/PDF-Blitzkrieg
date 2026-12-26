#!/usr/bin/env python3
"""Release verifier for PDF Blitzkrieg v0.3.4 (active profile-driven implementation).

Historical verifier/v1..v6 and root verify_artifact.py remain frozen snapshots and are not edited.
This verifier:
- Never crashes on missing files: each check is isolated in try/except, detail lambdas are lazy.
- Verifies bidirectional source manifest equality (repo == clean ws == pre-build manifest).
- Rebuilds script via npm run build in clean ws and checks SIX-way byte equality including APK entry.
- Enforces exact JUnit XML hashes (no stale XML), exact counts, skip allowlist and required tests.
- Pins debug signing cert SHA-256 and validates badging/sdk/target/sdk and scheme filters via aapt2.
- Runs tool unit self-tests and reports device instrumentation honestly (NOT_RUN without a device).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fingerprint import collect_build_inputs, diff_manifests
from fs_utils import atomic_write_json, sha256_file, tree_entries
from process_utils import run_command


def safe_sha(path: Path | None) -> str | None:
    try:
        if path is None or not path.is_file():
            return None
        return sha256_file(path)
    except Exception:
        return None


def parse_script_metadata(text: str) -> dict:
    return {
        "grants": re.findall(r"(?m)^//\s*@grant\s+(\S+)\s*$", text),
        "connects": re.findall(r"(?m)^//\s*@connect\s+(\S+)\s*$", text),
        "versions": re.findall(r"(?m)^//\s*@version\s+(.+?)\s*$", text),
        "noframes": bool(re.search(r"(?m)^//\s*@noframes\s*$", text)),
        "hasHeaderExact": text.startswith("// ==UserScript==\n"),
    }


def check_script_meta(text: str, meta_profile: dict) -> list[str]:
    info = parse_script_metadata(text)
    errs: list[str] = []
    if not info["hasHeaderExact"]:
        errs.append("script does not start with exact '// ==UserScript==\\n' header")
    expected_ver = meta_profile.get("version")
    if info["versions"] != [expected_ver]:
        errs.append(f"@version lines {info['versions']} != [{expected_ver}]")
    for grant in meta_profile.get("requiredGrants", []):
        if grant not in info["grants"]:
            errs.append(f"missing required @grant {grant} (grants={info['grants']})")
    for grant in meta_profile.get("forbiddenGrants", []):
        if grant in info["grants"]:
            errs.append(f"forbidden @grant present: {grant}")
    for conn in meta_profile.get("requiredConnects", []):
        if conn not in info["connects"]:
            errs.append(f"missing required @connect {conn}")
    if meta_profile.get("requireNoFrames", False) and not info["noframes"]:
        errs.append("@noframes directive missing")
    return errs


def parse_junit_suite(path: Path) -> dict:
    root = ET.parse(path).getroot()
    suites = [root] if root.tag == "testsuite" else list(root.findall("testsuite"))
    cases = []
    t = f = e = s = 0
    for suite in suites:
        t += int(suite.attrib.get("tests", 0))
        f += int(suite.attrib.get("failures", 0))
        e += int(suite.attrib.get("errors", 0))
        s += int(suite.attrib.get("skipped", 0))
        for tc in suite.findall("testcase"):
            cls = tc.attrib.get("classname", "")
            name = tc.attrib.get("name", "")
            cases.append({
                "id": f"{cls}#{name}",
                "skipped": tc.find("skipped") is not None,
                "failed": tc.find("failure") is not None or tc.find("error") is not None,
            })
    return {"tests": t, "failures": f, "errors": e, "skipped": s, "cases": cases}


def check_junit_results(
    module_xmls: dict[str, list[Path]],
    expected_modules: dict,
    allowed_skipped: set[str],
    required_cases: list[str],
    expected_xml_hashes: dict[str, str] | None = None,
    ws_root: Path | None = None,
) -> list[str]:
    errs: list[str] = []
    found_paths = {p.resolve() for paths in module_xmls.values() for p in paths}
    if expected_xml_hashes is not None and ws_root is not None:
        manifest_paths = {(ws_root / rel).resolve() for rel in expected_xml_hashes}
        if found_paths != manifest_paths:
            extra = [str(p) for p in found_paths - manifest_paths]
            missing = [str(p) for p in manifest_paths - found_paths]
            errs.append(f"JUnit XML set mismatch vs build manifest (extra={extra[:5]}, missing={missing[:5]})")
        for rel, expected_hash in expected_xml_hashes.items():
            p = ws_root / rel
            if safe_sha(p) != expected_hash:
                errs.append(f"JUnit XML changed after build or missing: {rel}")

    all_cases: dict[str, list[dict]] = {}
    for module, paths in module_xmls.items():
        if module in expected_modules and not paths:
            errs.append(f"module {module} has no JUnit XML files")
        t = f = e = s = 0
        for p in paths:
            parsed = parse_junit_suite(p)
            t += parsed["tests"]
            f += parsed["failures"]
            e += parsed["errors"]
            s += parsed["skipped"]
            for c in parsed["cases"]:
                all_cases.setdefault(c["id"], []).append(c)
        exp = expected_modules.get(module)
        if exp is not None:
            actual = {"tests": t, "failures": f, "errors": e, "skipped": s}
            want = {k: int(exp[k]) for k in ("tests", "failures", "errors", "skipped")}
            if actual != want:
                errs.append(f"module {module} JUnit summary {actual} != expected {want}")
    if expected_modules:
        unexpected_modules = set(module_xmls) - set(expected_modules)
        if unexpected_modules:
            errs.append(f"unexpected JUnit modules not in profile: {sorted(unexpected_modules)}")

    all_skipped = sorted(cid for cid, lst in all_cases.items() if any(c["skipped"] for c in lst))
    extra_skips = sorted(set(all_skipped) - allowed_skipped)
    if extra_skips:
        errs.append(f"skipped tests outside allowlist: {extra_skips}")
    not_skipped_allowlist = sorted(s for s in allowed_skipped if s not in set(all_skipped))
    if not_skipped_allowlist:
        errs.append(f"allowlisted skipped test IDs did not appear as skipped: {not_skipped_allowlist}")

    for req in required_cases:
        occurrences = all_cases.get(req, [])
        if not occurrences:
            errs.append(f"required test case missing from XML: {req}")
            continue
        for occ in occurrences:
            if occ["skipped"] or occ["failed"]:
                errs.append(f"required test case skipped or failed: {req} ({occ})")
    return errs


def parse_tap_summary(text: str) -> dict:
    out = {}
    for key in ("tests", "pass", "fail", "skipped"):
        matches = re.findall(rf"(?m)^#\s*{key}\s+(\d+)\s*$", text)
        out[key] = int(matches[-1]) if matches else None
    return out


def check_apksigner_and_badging(apk: Path, build_tools_dir: Path, apk_profile: dict) -> list[str]:
    errs: list[str] = []
    apksigner = build_tools_dir / "apksigner"
    aapt2 = build_tools_dir / "aapt2"
    if not apksigner.is_file() or not aapt2.is_file():
        return [f"build-tools binaries missing in {build_tools_dir}"]

    sig = run_command([str(apksigner), "verify", "--print-certs", str(apk)], timeout_s=45)
    if sig["exitCode"] != 0:
        errs.append(f"apksigner verify exited {sig['exitCode']}: {sig['stderr'][:200]}")
    combined = sig["stdout"] + "\n" + sig["stderr"]
    certs = re.findall(r"certificate SHA-256 digest:\s*([0-9a-fA-F:]+)", combined)
    norm_certs = [c.replace(":", "").lower() for c in certs]
    if apk_profile.get("certSha256") not in norm_certs:
        errs.append(f"APK signer SHA-256 {norm_certs} != pinned {apk_profile.get('certSha256')}")

    badging = run_command([str(aapt2), "dump", "badging", str(apk)], timeout_s=45)
    if badging["exitCode"] != 0:
        errs.append(f"aapt2 dump badging exited {badging['exitCode']}")
    else:
        b = badging["stdout"]
        pkg = re.search(r"package:\s+name='([^']+)'\s+versionCode='([^']+)'\s+versionName='([^']+)'", b)
        if not pkg:
            errs.append("could not parse package name/version from aapt2 badging")
        else:
            want = (apk_profile["packageName"], apk_profile["versionCode"], apk_profile["appVersion"])
            if pkg.groups() != want:
                errs.append(f"badging package/version {pkg.groups()} != {want}")
        sdk = re.search(r"(?:minSdkVersion|sdkVersion):'([^']+)'", b)
        tsdk = re.search(r"targetSdkVersion:'([^']+)'", b)
        if not sdk or sdk.group(1) != str(apk_profile["minSdk"]):
            errs.append(f"minSdk mismatch in badging: {sdk.group(1) if sdk else None}")
        if not tsdk or tsdk.group(1) != str(apk_profile["targetSdk"]):
            errs.append(f"targetSdk mismatch in badging: {tsdk.group(1) if tsdk else None}")

    xmltree = run_command([str(aapt2), "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk)], timeout_s=45)
    if xmltree["exitCode"] != 0:
        errs.append(f"aapt2 dump xmltree exited {xmltree['exitCode']}")
    else:
        xt = xmltree["stdout"]
        schemes = set(re.findall(r'android:scheme[^=\n]*="([^"]+)"', xt))
        for scheme in ("blitzkrieg", "pdfblitzkrieg"):
            if scheme not in schemes:
                errs.append(f"deep-link scheme missing in manifest: {scheme} (found {sorted(schemes)})")
        expected_authority = f"{apk_profile['packageName']}.fileprovider"
        if expected_authority not in xt:
            errs.append(f"FileProvider authority {expected_authority} missing from merged manifest")
    return errs


def run_tool_self_tests(repo: Path, expected_min: int) -> tuple[list[str], dict]:
    errs: list[str] = []
    res = run_command(
        [sys.executable, "-m", "unittest", "discover", "-s", str(repo / "verifier" / "tool"), "-p", "test_*.py", "-v"],
        cwd=repo / "verifier" / "tool", timeout_s=180,
    )
    combined = res["stderr"] + "\n" + res["stdout"]
    ran_m = re.search(r"Ran (\d+) tests", combined)
    ran = int(ran_m.group(1)) if ran_m else 0
    if res["exitCode"] != 0 or "OK" not in combined:
        errs.append(f"tool self-tests failed (exit={res['exitCode']}): {combined[-800:]}")
    if ran < expected_min:
        errs.append(f"tool self-test count {ran} < expected minimum {expected_min}")
    return errs, {"exitCode": res["exitCode"], "ran": ran}


def probe_and_maybe_run_device_tests(sdk_dir: Path, ws: Path, require_device: bool, gradle_bin: str, java_home: Path) -> tuple[str, dict]:
    adb = sdk_dir / "platform-tools" / "adb"
    devices: list[str] = []
    if adb.is_file():
        dev = run_command([str(adb), "devices"], timeout_s=15)
        for line in dev["stdout"].splitlines()[1:]:
            parts = line.strip().split("\t")
            if len(parts) == 2 and parts[1] == "device":
                devices.append(parts[0])
    if not devices:
        return "NOT_RUN", {"reason": "no Android device/emulator attached", "requireDeviceFlag": require_device}

    import os
    env = dict(os.environ)
    env["JAVA_HOME"] = str(java_home)
    env["ANDROID_HOME"] = str(sdk_dir)
    env["PATH"] = f"{java_home}/bin:{env.get('PATH', '')}"
    res = run_command(
        [gradle_bin, "--offline", "--no-daemon", ":core:connectedDebugAndroidTest", ":app:connectedDebugAndroidTest"],
        cwd=ws, env=env, timeout_s=1800,
    )
    xml_files = list(ws.glob("**/build/outputs/androidTest-results/connected/*.xml"))
    t = f = e = 0
    for p in xml_files:
        root = ET.parse(p).getroot()
        t += int(root.attrib.get("tests", 0))
        f += int(root.attrib.get("failures", 0))
        e += int(root.attrib.get("errors", 0))
    ok = res["exitCode"] == 0 and t > 0 and f == 0 and e == 0
    return ("PASS" if ok else "FAILED"), {
        "devices": devices, "tests": t, "failures": f, "errors": e, "xmlFiles": len(xml_files), "exitCode": res["exitCode"],
    }


def main() -> int:
    default_repo = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, default=None)
    parser.add_argument("--build-result", type=Path, default=None)
    parser.add_argument("--apk", type=Path, default=None)
    parser.add_argument("--script", type=Path, default=None)
    parser.add_argument("--repo", type=Path, default=default_repo)
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--require-device", action="store_true")
    args = parser.parse_args()

    repo = args.repo.resolve()
    profile_path = (args.profile or (repo / "verifier" / "releases" / "v0.3.4.json")).resolve()
    profile = json.loads(profile_path.read_text(encoding="utf-8"))
    required_profile_keys = (
        "paths", "tools", "cleanBuild", "unitTests", "scriptTests", "protectedEvidence", "toolSelfTests", "apk", "script",
    )
    missing_profile_keys = [key for key in required_profile_keys if key not in profile]
    if profile.get("profileKind") == "record-only" or missing_profile_keys:
        print(json.dumps({
            "error": "profile is not a runnable verification profile",
            "profile": str(profile_path),
            "profileKind": profile.get("profileKind"),
            "missingKeys": missing_profile_keys,
        }, ensure_ascii=False, indent=2), file=sys.stderr)
        return 2

    build_result_path = (args.build_result or Path(profile["paths"]["buildResult"])).resolve()
    apk_path = (args.apk or Path(profile["paths"]["apk"])).resolve()
    script_path = (args.script or Path(profile["paths"]["script"])).resolve()

    checks: list[dict] = []

    def add_check(name: str, fn) -> None:
        try:
            errs, detail = fn()
            checks.append({"name": name, "pass": len(errs) == 0, "errors": errs, "detail": detail})
        except Exception as exc:
            import traceback
            checks.append({"name": name, "pass": False, "errors": [f"check raised {type(exc).__name__}: {exc}"],
                           "detail": traceback.format_exc(limit=3)})

    # Load build-result safely; individual checks guard on None.
    build = None
    if build_result_path.is_file():
        build = json.loads(build_result_path.read_text(encoding="utf-8"))
    ws_root = Path(build["ws"]).resolve() if build and build.get("ws") else None

    add_check("build_result_and_clean_provenance", lambda: _check_clean_provenance(build, build_result_path, repo, ws_root, profile))

    def _apk_zip():
        errs = []
        detail = {}
        if not apk_path.is_file():
            return ["delivered APK missing"], {}
        with zipfile.ZipFile(apk_path) as zf:
            bad = zf.testzip()
            if bad is not None:
                errs.append(f"APK zip CRC failure at {bad}")
            names = zf.namelist()
            detail["entryCount"] = len(names)
        info = build.get("apk") if build else None
        sha = sha256_file(apk_path)
        if info and info.get("sha256") and sha != info["sha256"]:
            errs.append(f"delivered APK sha256 != clean-built APK sha256 ({sha} vs {info['sha256']})")
        if sha != profile["apk"]["sha256"] or apk_path.stat().st_size != int(profile["apk"]["bytes"]):
            errs.append("delivered APK sha256/bytes differ from pinned release profile")
        return errs, {**detail, "sha256": sha, "bytes": apk_path.stat().st_size}
    add_check("apk_archive_and_hash", _apk_zip)

    def _script_six_way():
        errs = check_script_meta(script_path.read_text(encoding="utf-8") if script_path.is_file() else "", profile["script"])
        if not script_path.is_file():
            return ["delivered script missing"], {}
        data = script_path.read_bytes()
        sha = safe_sha(script_path)
        if sha != profile["script"]["sha256"] or len(data) != int(profile["script"]["bytes"]):
            errs.append("delivered script sha256/bytes differ from pinned profile")
        sources = {}
        paths = [
            ("delivered", script_path),
            ("repoDist", repo / "userscript/dist/Blitzkrieg-Extractor.user.js"),
            ("repoRaw", repo / "app/src/main/res/raw/blitzkrieg_extractor_user.js"),
        ]
        if ws_root:
            paths += [
                ("wsDistFreshBuild", ws_root / "userscript/dist/Blitzkrieg-Extractor.user.js"),
                ("wsRaw", ws_root / "app/src/main/res/raw/blitzkrieg_extractor_user.js"),
            ]
        for label, p in paths:
            b = p.read_bytes() if p.is_file() else None
            sources[label] = None if b is None else sha256_file(p)
            if b != data:
                errs.append(f"script byte mismatch at {label} ({p})")
        with zipfile.ZipFile(apk_path) as zf:
            apk_entry = zf.read("res/raw/blitzkrieg_extractor_user.js") if "res/raw/blitzkrieg_extractor_user.js" in zf.namelist() else None
        sources["apkRawEntry"] = sha256_file_in_bytes(apk_entry)
        if apk_entry != data:
            errs.append("APK embedded res/raw/blitzkrieg_extractor_user.js != delivered script")
        return errs, sources
    add_check("script_header_and_six_way_bytes", _script_six_way)

    def _junit():
        if not build or not ws_root:
            return ["build result / ws missing"], {}
        xml_dirs = {
            "core": sorted((ws_root / "core/build/test-results/testDebugUnitTest").glob("*.xml")),
            "bridge": sorted((ws_root / "bridge/build/test-results/testDebugUnitTest").glob("*.xml")),
            "app": sorted((ws_root / "app/build/test-results/testDebugUnitTest").glob("*.xml")),
        }
        errs = check_junit_results(
            xml_dirs,
            profile["unitTests"]["modules"],
            set(profile["unitTests"]["allowedSkipped"]),
            profile["unitTests"]["requiredTestCases"],
            build.get("unitTestXmlManifest"),
            ws_root,
        )
        return errs, {m: len(p) for m, p in xml_dirs.items()}
    add_check("junit_xml_exact_and_skips", _junit)

    def _tap():
        if not build:
            return ["build result missing"], {}
        tstep = build["scriptBuild"]["testStep"]
        log_p = Path(tstep.get("logPath") or tstep.get("wsLogPath"))
        if not log_p.is_file():
            return [f"script test log missing: {log_p}"], {}
        sha = sha256_file(log_p)
        expected_sha = tstep.get("logSha256") or tstep.get("wsLogSha256")
        if sha != expected_sha:
            return ["script test log sha256 mismatch"], {}
        tap = parse_tap_summary(log_p.read_text(encoding="utf-8", errors="replace"))
        want = profile["scriptTests"]
        errs = []
        for k in ("tests", "pass", "fail", "skipped"):
            if tap.get(k) != int(want[k]):
                errs.append(f"TAP {k}={tap.get(k)} != profile {want[k]}")
        return errs, tap
    add_check("script_node_tap_tests", _tap)

    add_check("apk_signature_badging_manifest", lambda: (
        check_apksigner_and_badging(apk_path, Path(profile["tools"]["buildToolsDir"]), profile["apk"]),
        {"checkedTools": profile["tools"]["buildToolsDir"]},
    ) if apk_path.is_file() else (["APK missing"], {}))

    def _font_and_sources():
        errs = []
        otf = repo / "core/src/main/assets/blitzkrieg_text.otf"
        meta_p = repo / "core/tools/visual_text_font_source.json"
        meta = json.loads(meta_p.read_text(encoding="utf-8"))
        font_sha = safe_sha(otf)
        if font_sha != meta.get("outputSha256") or (otf.stat().st_size if otf.is_file() else None) != int(meta.get("outputBytes", -1)):
            errs.append("bundled OTF bytes/SHA-256 do not match visual_text_font_source.json metadata")
        from font_audit import audit as font_audit_run
        fa = font_audit_run(otf)
        if not fa["ok"] or not fa["hasCjkWen"]:
            errs.append(f"font cmap/ToUnicode e2e audit failed: {fa}")
        contract_src = (repo / "core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt").read_text(encoding="utf-8")
        bridge_cv = (repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/ContractValidator.kt").read_text(encoding="utf-8")
        if "SUPPORTED_VERSIONS" not in contract_src or "SUPPORTED_VERSIONS" not in bridge_cv:
            errs.append("SUPPORTED_VERSIONS single-source constant missing")
        if "listOf(1, 2, 3)" in bridge_cv:
            errs.append("bridge ContractValidator still hardcodes listOf(1, 2, 3)")
        return errs, {"fontSha256": font_sha}
    add_check("font_and_shared_constants", _font_and_sources)

    def _evidence_and_repo_hygiene():
        errs = []
        ev = profile["protectedEvidence"]
        in117 = repo / ev["in117Path"]
        if not in117.is_file() or in117.stat().st_size != int(ev["in117Bytes"]) or safe_sha(in117) != ev["in117Sha256"]:
            errs.append("117 protected evidence size/SHA-256 changed")
        elif in117.read_bytes().endswith(b"\n"):
            errs.append("117 protected evidence gained trailing newline")
        base_manifest = json.loads((repo / ev["baselineManifestPath"]).read_text(encoding="utf-8"))["files"]
        changed = 0
        missing = 0
        for rel, info in base_manifest.items():
            p = repo / rel
            if not p.is_file():
                missing += 1
            elif p.stat().st_size != int(info["size"]) or safe_sha(p) != info["sha256"]:
                changed += 1
        if changed or missing:
            errs.append(f"historical baseline files altered: changed={changed}, missing={missing} (must be 0/0)")
        root_apks = [p.name for p in repo.glob("*.apk")]
        if root_apks:
            errs.append(f"root-level APK files present: {root_apks}")
        lp = repo / "local.properties"
        if lp.exists():
            lines = [l.strip() for l in lp.read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")]
            if any(not l.startswith("sdk.dir=") for l in lines):
                errs.append("local.properties contains unexpected non-sdk.dir entries")
        return errs, {"baselineFilesVerified": len(base_manifest), "baselineChanged": changed, "baselineMissing": missing}
    add_check("protected_117_and_historical_files_untouched", _evidence_and_repo_hygiene)

    def _self_tests():
        errs, detail = run_tool_self_tests(repo, int(profile["toolSelfTests"]["minTests"]))
        return errs, detail
    add_check("verifier_tool_self_tests", _self_tests)

    # Device instrumentation explicitly reported (never implied PASS without execution).
    device_status, device_detail = probe_and_maybe_run_device_tests(
        Path(profile["tools"]["sdkDir"]),
        ws_root or repo,
        args.require_device or bool(profile.get("deviceInstrumentationRequired", False)),
        profile.get("gradleBin", "/tmp/toolchain/gradle-8.9/bin/gradle"),
        Path(profile["tools"]["javaHome"]),
    )
    if (args.require_device or profile.get("deviceInstrumentationRequired")) and device_status != "PASS":
        checks.append({"name": "device_instrumentation_required", "pass": False, "errors": [f"deviceInstrumentation={device_status}"], "detail": device_detail})

    all_pass = all(c["pass"] for c in checks)
    overall_status = (
        "PASS_LOCAL_AND_DEVICE" if all_pass and device_status == "PASS"
        else ("PASS_LOCAL_ONLY_DEVICE_NOT_RUN" if all_pass and device_status == "NOT_RUN" else "FAIL")
    )
    report = {
        "release": profile["release"],
        "allChecksPassed": all_pass,
        "deviceInstrumentation": device_status,
        "deviceDetail": device_detail,
        "remoteSync": "NOT_RUN_GITHUB_PLUGIN_UNAVAILABLE",
        "result": overall_status,
        "checks": checks,
    }
    out_path = args.out or (repo / "verifier/runs" / "latest-v034-verification-result.json")
    # Never write into historical fixed name unless caller passes explicit --out; default is new unique path.
    if args.out is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_json(out_path, report)
    else:
        import time as _time
        default_out = repo / "verifier/runs" / f"v034-verification-{int(_time.time())}.json"
        atomic_write_json(default_out, report)
        out_path = default_out
    failed = [c["name"] for c in checks if not c["pass"]]
    print(json.dumps({"result": overall_status, "deviceInstrumentation": device_status, "failedChecks": failed, "out": str(out_path)}, ensure_ascii=False, indent=2))
    return 0 if all_pass else 1


def sha256_file_in_bytes(data: bytes | None) -> str | None:
    if data is None:
        return None
    import hashlib
    return hashlib.sha256(data).hexdigest()


def _check_clean_provenance(build: dict | None, build_result_path: Path, repo: Path, ws_root: Path | None, profile: dict) -> tuple[list[str], dict]:
    errs: list[str] = []
    if build is None or ws_root is None:
        return ["build-result.json not found or unreadable"], {}
    if not ws_root.is_dir() or ws_root == repo:
        errs.append(f"ws is not an independent clean workspace: {ws_root}")
    clean = build.get("cleanInvocation")
    inv = build.get("buildInvocation")
    if not clean or int(clean.get("exitCode", -1)) != 0 or "clean" not in clean.get("argv", []):
        errs.append("clean invocation missing or failed")
    req_tasks = set(profile["cleanBuild"]["requiredTasks"])
    if not inv or int(inv.get("exitCode", -1)) != 0:
        errs.append("build invocation missing or exitCode != 0")
    else:
        argv = inv["argv"]
        if "--no-build-cache" not in argv:
            errs.append("build argv lacks --no-build-cache")
        if "clean" in argv:
            errs.append("build argv mixes clean in same parallel invocation (clean must be separate)")
        missing_tasks = sorted(req_tasks - set(argv))
        if missing_tasks:
            errs.append(f"exact required Gradle tasks missing from argv (prefix match rejected): {missing_tasks}")
        for step in (clean, inv):
            log_p = Path(step.get("logPath") or step.get("wsLogPath", ""))
            if not log_p.is_file():
                errs.append(f"build log file missing: {log_p}")
            else:
                if safe_sha(log_p) != step.get("logSha256", step.get("wsLogSha256")):
                    errs.append(f"build log sha256 mismatch: {log_p}")
                content = log_p.read_text(encoding="utf-8", errors="replace")
                if step is inv and "BUILD SUCCESSFUL" not in content:
                    errs.append("build log does not contain 'BUILD SUCCESSFUL'")
    manifest = build.get("inputManifest") or {}
    if "userscript/src/meta.js" not in manifest:
        errs.append("inputManifest omits userscript/src/meta.js")
    if "local.properties" in manifest:
        errs.append("inputManifest improperly includes machine-specific local.properties")
    for extra_req in ("benchmark/runner/build.gradle.kts", "app/build.gradle.kts", "settings.gradle.kts"):
        if extra_req not in manifest and (repo / extra_req).exists():
            errs.append(f"inputManifest omits {extra_req}")
    try:
        live_repo = collect_build_inputs(repo)
        live_ws = collect_build_inputs(ws_root)
        d1 = diff_manifests(manifest, live_repo)
        d2 = diff_manifests(manifest, live_ws)
        if not d1["equal"]:
            errs.append(f"bidirectional manifest vs repo mismatch: {str(d1)[:300]}")
        if not d2["equal"]:
            errs.append(f"bidirectional manifest vs ws mismatch: {str(d2)[:300]}")
    except Exception as exc:
        errs.append(f"manifest recomputation failed: {exc}")
    if not build.get("scriptBuild", {}).get("distOnlyFormalScript"):
        errs.append("clean ws userscript/dist contains non-formal files")
    return errs, {"inputFiles": len(manifest), "ws": str(ws_root)}


if __name__ == "__main__":
    sys.exit(main())
