#!/usr/bin/env python3
"""Independent executable verifier for PDF Blitzkrieg v0.3.1 (G1-G5 + G6 local invariants).

Usage:
  python3 verifier/v3/verify_v031.py --ws /tmp/pdfb-v031-final-ws2 \
    --apk-out /mnt/agents/output/PDF-Blitzkrieg-v0.3.1-调试版.apk \
    --script-out /mnt/agents/output/Blitzkrieg-Extractor.user.js

Does NOT mark real-device / real-reader / Edge benchmark checks as run. G6 remote
readback remains a separate GitHub-side gate.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

REPO = Path("/mnt/agents/output/app")
BT = Path("/tmp/blitzkrieg-v030-android-sdk/build-tools/34.0.0")
JDK = "/tmp/pdfb-tools/jdk-17"

failures = []
metrics = {}


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}: {name} {detail}")
    if not ok:
        failures.append(f"{name}: {detail}")


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(cmd, cwd=None):
    env = dict(os.environ, JAVA_HOME=JDK)
    return subprocess.run(cmd, cwd=cwd, env=env, text=True, capture_output=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ws", required=True)
    ap.add_argument("--apk-out", required=True)
    ap.add_argument("--script-out", required=True)
    args = ap.parse_args()
    ws = Path(args.ws)

    # 1. Clean-build source fingerprint must match persistent workspace Gradle inputs.
    mismatches = []
    compared = 0
    for rel_root in ["app/src", "core/src", "bridge/src"]:
        for p in sorted((REPO / rel_root).rglob("*")):
            if p.is_file():
                rel = p.relative_to(REPO)
                other = ws / rel
                compared += 1
                if not other.is_file() or sha256(p) != sha256(other):
                    mismatches.append(str(rel))
    for rel in ["app/build.gradle.kts", "core/build.gradle.kts", "bridge/build.gradle.kts",
                "build.gradle.kts", "settings.gradle.kts", "gradle.properties"]:
        compared += 1
        if sha256(REPO / rel) != sha256(ws / rel):
            mismatches.append(rel)
    check("isolated build inputs identical to delivered source", not mismatches,
          f"files={compared} mismatches={mismatches[:5]}")

    # 2. G1 bridge static contract + real JUnit XML results.
    bridge_src = (REPO / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt").read_text()
    check("bridge bypasses parseBody and decodes raw bytes strictly as UTF-8",
          "session.parseBody" not in bridge_src and ".parseBody(files)" not in bridge_src and "CodingErrorAction.REPORT" in bridge_src
          and "STRICT_UTF8.newDecoder().decode" in bridge_src
          and "Content-Length required" in bridge_src and "Request body exceeds 50 MiB" in bridge_src)
    bridge_ts = (REPO / "userscript/src/bridge.ts").read_text()
    check("userscript declares application/json; charset=utf-8",
          "application/json; charset=utf-8" in bridge_ts)

    suites = {}
    names_by_mod = {}
    for mod in ["core", "bridge", "app"]:
        xmls = sorted((ws / mod / "build/test-results/testDebugUnitTest").glob("TEST-*.xml"))
        tests = skipped = failures_n = errors = 0
        names = set()
        for xf in xmls:
            root = ET.parse(xf).getroot()
            tests += int(root.attrib.get("tests", 0))
            skipped += int(root.attrib.get("skipped", 0))
            failures_n += int(root.attrib.get("failures", 0))
            errors += int(root.attrib.get("errors", 0))
            for tc in root.iter("testcase"):
                names.add(tc.attrib.get("name", ""))
        suites[mod] = {"suites": len(xmls), "tests": tests, "skipped": skipped,
                       "failures": failures_n, "errors": errors}
        names_by_mod[mod] = names
    metrics["jvm"] = suites
    check("Core JVM XML tests all pass",
          suites["core"]["tests"] >= 50 and suites["core"]["failures"] == 0 and suites["core"]["errors"] == 0,
          json.dumps(suites["core"]))
    check("Bridge JVM XML tests all pass",
          suites["bridge"]["tests"] >= 16 and suites["bridge"]["failures"] == 0 and suites["bridge"]["errors"] == 0,
          json.dumps(suites["bridge"]))
    check("G1 socket regression cases executed and passed",
          {"charsetlessContentTypePreservesChineseAcrossSplitPackets",
           "malformedUtf8IsRejectedWithoutQueueingJob",
           "rejectsOversizedDeclaredBody"}.issubset(names_by_mod["bridge"]))
    check("G4 geometry and textScaleX regression cases executed and passed",
          {"uniformScaleIsIndependentOfSliceHeight",
           "structuredTextDrawDoesNotHorizontallyStretchGlyphs"}.issubset(names_by_mod["core"]))

    prep_src = (REPO / "core/src/main/java/dev/pdfblitzkrieg/core/PreparedPage.kt").read_text()
    stext = prep_src.split("internal class StructuredTextOp", 1)[1].split("internal object VisualTextFont", 1)[0]
    check("native structured transform uses one constant scale and textScaleX=1f",
          "val scale = geometry.contentWidth / sourceWidth" in prep_src
          and "paint.textScaleX = 1f" in stext and "paint.textScaleX = (" not in stext)

    # 3. G2 userscript typecheck + unit tests (run fresh, never trust stale summaries).
    tc = run(["npm", "run", "typecheck"], cwd=REPO / "userscript")
    check("userscript npm run typecheck rc=0", tc.returncode == 0, (tc.stdout + tc.stderr)[-300:] if tc.returncode else "")
    ut = run(["npm", "test"], cwd=REPO / "userscript")
    out = ut.stdout + ut.stderr
    mpass = re.search(r"^# pass (\d+)", out, re.M)
    mfail = re.search(r"^# fail (\d+)", out, re.M)
    npass = int(mpass.group(1)) if mpass else 0
    nfail = int(mfail.group(1)) if mfail else -1
    metrics["userscript"] = {"pass": npass, "fail": nfail, "rc": ut.returncode}
    check("userscript unit tests >=91 pass and 0 fail", ut.returncode == 0 and npass >= 91 and nfail == 0,
          json.dumps(metrics["userscript"]))

    # 4. G3 real Chromium fixture gate.
    g3 = run(["python3", str(REPO / "userscript/test/e2e/run_fixture.py")])
    g3out = g3.stdout + g3.stderr
    pass_lines = [ln for ln in g3out.splitlines() if ln.startswith("PASS:")]
    check("G3 Chromium fixture all checks pass (>=10 checks, 0 FAIL)",
          g3.returncode == 0 and len(pass_lines) >= 10 and "FAIL:" not in g3out,
          f"pass_lines={len(pass_lines)} rc={g3.returncode}")
    for ln in pass_lines:
        print("   " + ln)

    # 4b. Real four-path workflow report (captured via playwright-cli in this iteration).
    wf_files = sorted((REPO / "verifier/runs").glob("315-v031-four-path-workflow.json"))
    if wf_files:
        wf = json.loads(wf_files[0].read_text())
        check("four-path workflow report passed with v0.3.1 and zero errors",
              wf.get("status") == "passed" and wf.get("userscriptVersion") == "0.3.1"
              and not wf.get("pageErrors") and not wf.get("consoleErrors"))
    else:
        check("four-path workflow report present", False, "missing 315-v031-four-path-workflow.json")

    # 5. G5 APK artifact checks + three-way script hash equality.
    built_apk = ws / "app/build/outputs/apk/debug/app-debug.apk"
    apk_out = Path(args.apk_out)
    script_out = Path(args.script_out)
    dist_script = REPO / "userscript/dist/Blitzkrieg-Extractor.user.js"
    raw_script = REPO / "app/src/main/res/raw/blitzkrieg_extractor_user.js"
    check("all three script copies share one SHA-256",
          sha256(dist_script) == sha256(raw_script) == sha256(script_out), sha256(dist_script))
    check("delivered APK equals clean-build APK byte-for-byte",
          built_apk.is_file() and apk_out.is_file() and sha256(built_apk) == sha256(apk_out),
          sha256(apk_out) if apk_out.is_file() else "missing")
    metrics["apk"] = {"sha256": sha256(apk_out), "size": apk_out.stat().st_size,
                      "scriptSha256": sha256(script_out)}

    with zipfile.ZipFile(apk_out) as zf:
        check("APK zip CRC integrity", zf.testzip() is None)
        names = set(zf.namelist())
        import base64
        import io
        from PIL import Image
        embedded = zf.read("res/raw/blitzkrieg_extractor_user.js")
        check("APK embedded script matches dist SHA-256",
              hashlib.sha256(embedded).hexdigest() == sha256(dist_script),
              hashlib.sha256(embedded).hexdigest())
        font_entries = [n for n in names if n.endswith("blitzkrieg_text.otf")]
        lic_entries = [n for n in names if "blitzkrieg_text_OFL" in n or "third_party_notices" in n]
        check("APK contains bundled non-variable font and license/notices",
              len(font_entries) == 1 and len(lic_entries) >= 1 and
              hashlib.sha256(zf.read(font_entries[0])).hexdigest() ==
              sha256(REPO / "core/src/main/assets/blitzkrieg_text.otf"))

    za = run([str(BT / "zipalign"), "-c", "-v", "4", str(apk_out)])
    check("zipalign -c -v 4 passes", za.returncode == 0)
    signer = run([str(BT / "apksigner"), "verify", "--print-certs", str(apk_out)])
    check("apksigner verify passes", signer.returncode == 0, signer.stdout.splitlines()[-1] if signer.returncode == 0 and signer.stdout else "")
    badging = run([str(BT / "aapt"), "dump", "badging", str(apk_out)])
    check("APK versionCode=10 versionName=0.3.1",
          "versionCode='10'" in badging.stdout and "versionName='0.3.1'" in badging.stdout)

    android_tests = list((ws / "core/build/outputs/apk/androidTest/debug").glob("*.apk")) + \
                    list((ws / "app/build/outputs/apk/androidTest/debug").glob("*.apk"))
    ok_test_apks = len(android_tests) >= 2
    for ap in android_tests:
        with zipfile.ZipFile(ap) as zf:
            ok_test_apks = ok_test_apks and zf.testzip() is None
    check("Core and App AndroidTest APKs compiled and CRC-valid", ok_test_apks,
          [str(p.relative_to(ws)) for p in android_tests])

    # 6. G6 local safety invariants (remote write/readback tracked separately).
    f117 = REPO / "verifier/runs/117-v016-portal-contract.json"
    check("evidence 117 local original bytes untouched",
          f117.stat().st_size == 158687 and sha256(f117) == "0c8c0239b388bafe9f17bb7766dc7a1a7308ee935fe16c86671835a73898923e")
    sync_map = json.loads((REPO / "verifier/runs/245-v030-local-sync-git-blob-map.json").read_text())
    check("no root APK and local.properties excluded from remote sync map",
          not list(REPO.glob("*.apk")) and "local.properties" not in sync_map)

    metrics["result"] = "FAIL" if failures else "PASS_LOCAL_G1_TO_G5_AND_G6_LOCAL_INVARIANTS_ONLY"
    metrics["not_run"] = ["real Android device PdfDocument", "real PDF reader link click/selection",
                          "real X browser / Tampermonkey host", "Edge/system PrintManager benchmark",
                          "GitHub remote sync (G6 remote gate, plugin MCP unavailable)"]
    print("METRICS_JSON=" + json.dumps(metrics, ensure_ascii=False))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
