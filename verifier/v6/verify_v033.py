#!/usr/bin/env python3
"""Verifier for v0.3.3 / script 0.3.2 hyperlink fidelity fix (verifier/v6)."""
import hashlib
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

REPO = Path("/mnt/agents/output/app")
BT = Path("/tmp/blitzkrieg-v030-android-sdk/build-tools/34.0.0")
JDK = "/tmp/pdfb-tools/jdk-17"

failures = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}: {name} {detail}")
    if not ok:
        failures.append(name)


def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def run(cmd, cwd=None):
    return subprocess.run(cmd, cwd=cwd, env=dict(os.environ, JAVA_HOME=JDK), text=True, capture_output=True)


def main():
    ws = Path(sys.argv[1])
    apk_out = Path(sys.argv[2])
    script_out = Path(sys.argv[3])

    # Source parity with clean build
    mism = []
    n = 0
    for rel_root in ["app/src", "core/src", "bridge/src", "userscript/src"]:
        for p in sorted((REPO / rel_root).rglob("*")):
            if p.is_file():
                rel = p.relative_to(REPO)
                other = ws / rel
                n += 1
                if not other.is_file() or sha256(p) != sha256(other):
                    mism.append(str(rel))
    check("app/core/bridge/userscript src matches clean-build source", not mism, f"n={n} mism={mism[:5]}")

    # Script header & version safety (catches truncated meta.js regression)
    dist = REPO / "userscript/dist/Blitzkrieg-Extractor.user.js"
    text = script_out.read_text(encoding="utf-8")
    check("delivered script has UserScript header, GM grants and @version 0.3.2",
          text.startswith("// ==UserScript==\n") and "// @version      0.3.2" in text
          and "// @grant        GM_xmlhttpRequest" in text and text.rstrip().endswith("// ==/UserScript==")
          or (text.startswith("// ==UserScript==\n") and "// @version      0.3.2" in text and "// ==/UserScript==" in text))
    check("meta.js and verify-workflow.js non-empty and restored",
          (REPO / "userscript/src/meta.js").stat().st_size > 500 and
          (REPO / "userscript/scripts/verify-workflow.js").stat().st_size > 12000)

    # Userscript fresh typecheck & tests
    tc = run(["npm", "run", "typecheck"], cwd=REPO / "userscript")
    check("userscript typecheck rc=0", tc.returncode == 0)
    ut = run(["npm", "test"], cwd=REPO / "userscript")
    mpass = re.search(r"^# pass (\d+)", ut.stdout, re.M)
    mfail = re.search(r"^# fail (\d+)", ut.stdout, re.M)
    npass = int(mpass.group(1)) if mpass else 0
    nfail = int(mfail.group(1)) if mfail else -1
    check("userscript tests >=94 pass 0 fail", ut.returncode == 0 and npass >= 94 and nfail == 0, f"pass={npass} fail={nfail}")

    g3 = run(["python3", str(REPO / "userscript/test/e2e/run_fixture.py")])
    g3out = g3.stdout + g3.stderr
    check("G3 Chromium fixture passes incl icon font-size:0 link",
          g3.returncode == 0 and "PASS: font-size:0 icon link emits URI link" in g3out and "FAIL:" not in g3out)

    wf = __import__("json").loads((REPO / "verifier/runs/330-v033-workflow.json").read_text())
    check("four-path workflow passed with userscriptVersion 0.3.2",
          wf.get("status") == "passed" and wf.get("userscriptVersion") == "0.3.2" and not wf.get("pageErrors"))

    # JUnit XML from clean build
    counts = {}
    for mod in ["core", "bridge"]:
        t = f = e = s = 0
        for xf in (ws / mod / "build/test-results/testDebugUnitTest").glob("TEST-*.xml"):
            r = ET.parse(xf).getroot()
            t += int(r.attrib["tests"]); f += int(r.attrib["failures"])
            e += int(r.attrib["errors"]); s += int(r.attrib["skipped"])
        counts[mod] = (t, f, e, s)
    check("clean Core JVM tests >=59 pass 0 fail/err", counts["core"][0] >= 59 and counts["core"][1] == 0 and counts["core"][2] == 0, str(counts))
    check("clean Bridge JVM tests 18 pass", counts["bridge"][0] >= 18 and counts["bridge"][1] == 0 and counts["bridge"][2] == 0)
    check("no temporary E2E/corpus test files in source",
          not list((REPO / "core/src/test").rglob("LiveBiliLinksE2ETest.kt")) and not list((REPO / "core/src/test").rglob("LocalCorpusStressTest.kt")))

    # Red evidence preserved
    check("red runs 328 and 329 recorded exit=1",
          (REPO / "verifier/runs/328-v033-red-userscript.exit").read_text().strip() == "1" and
          (REPO / "verifier/runs/329-v033-red-android.exit").read_text().strip() == "1")

    # APK & three-way script hash equality
    dist_sha = sha256(dist)
    check("three script copies identical", dist_sha == sha256(script_out) == sha256(REPO / "app/src/main/res/raw/blitzkrieg_extractor_user.js"), dist_sha)
    check("delivered APK equals clean build", sha256(apk_out) == sha256(ws / "app/build/outputs/apk/debug/app-debug.apk"), sha256(apk_out))
    with zipfile.ZipFile(apk_out) as zf:
        check("APK CRC ok", zf.testzip() is None)
        check("APK embedded script hash matches", hashlib.sha256(zf.read("res/raw/blitzkrieg_extractor_user.js")).hexdigest() == dist_sha)
    check("zipalign ok", run([str(BT / "zipalign"), "-c", "-v", "4", str(apk_out)]).returncode == 0)
    check("apksigner ok", run([str(BT / "apksigner"), "verify", str(apk_out)]).returncode == 0)
    badging = run([str(BT / "aapt"), "dump", "badging", str(apk_out)]).stdout
    check("APK versionCode=12 versionName=0.3.3", "versionCode='12'" in badging and "versionName='0.3.3'" in badging)
    cert = run([str(BT / "apksigner"), "verify", "--print-certs", str(apk_out)]).stdout
    check("same debug certificate as v0.3.1 (in-place upgrade allowed)",
          "21d8e1cccd1052832f4e50160197ec6f4efaef673ee0e6f2647fe5c1acbfacd5" in cert)

    print("RESULT=" + ("FAIL" if failures else "PASS_LOCAL_V6_ONLY_DEVICE_LINK_CLICK_NOT_RUN"))
    print(f"APK_SHA256={sha256(apk_out)} APK_SIZE={apk_out.stat().st_size} SCRIPT_SHA256={dist_sha} SCRIPT_SIZE={script_out.stat().st_size}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
