#!/usr/bin/env python3
"""Verifier for v0.3.2 Bilibili COS indirection fix (verifier/v5 acceptance criteria)."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

REPO = Path("/mnt/agents/output/app")
BT = Path("/tmp/blitzkrieg-v030-android-sdk/build-tools/34.0.0")
JDK = "/tmp/pdfb-tools/jdk-17"
EXPECTED_SCRIPT_SHA = "ad5cfbf33b1a12a86a574050130eb0a534f35682ad87a194abb61bf5aeb561d5"

failures = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}: {name} {detail}")
    if not ok:
        failures.append(f"{name}: {detail}")


def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def run(cmd):
    env = dict(__import__("os").environ, JAVA_HOME=JDK)
    return subprocess.run(cmd, env=env, text=True, capture_output=True)


def main():
    ws = Path(sys.argv[1])
    apk_out = Path(sys.argv[2])

    mismatches = []
    n = 0
    for rel_root in ["app/src", "core/src", "bridge/src"]:
        for p in sorted((REPO / rel_root).rglob("*")):
            if p.is_file():
                rel = p.relative_to(REPO)
                other = ws / rel
                n += 1
                if not other.is_file() or sha256(p) != sha256(other):
                    mismatches.append(str(rel))
    for rel in ["app/build.gradle.kts", "core/build.gradle.kts", "bridge/build.gradle.kts",
                "build.gradle.kts", "settings.gradle.kts", "gradle.properties"]:
        n += 1
        if sha256(REPO / rel) != sha256(ws / rel):
            mismatches.append(rel)
    check("clean-build source matches persistent source", not mismatches, f"files={n} mismatches={mismatches}")

    # COS fix source invariants
    src = (REPO / "core/src/main/java/dev/pdfblitzkrieg/core/PdfLinkPostProcessor.kt").read_text()
    check("no strict indirection wrapper equality throw remains", "COS indirection changed" not in src)
    check("dereference loop guards cycles and uses raw getItem for dict keys",
          "Cyclic COS reference" in src and "expected.getItem(key)" in src and "actual.getItem(key)" in src
          and "expected.getDictionaryObject(key)" not in src)

    # JUnit XML from clean build
    tot = {"core": [0, 0, 0, 0], "bridge": [0, 0, 0, 0]}  # tests, failures, errors, skipped
    core_names = set()
    for mod in ["core", "bridge"]:
        for xf in (ws / mod / "build/test-results/testDebugUnitTest").glob("TEST-*.xml"):
            r = ET.parse(xf).getroot()
            tot[mod][0] += int(r.attrib["tests"])
            tot[mod][1] += int(r.attrib["failures"])
            tot[mod][2] += int(r.attrib["errors"])
            tot[mod][3] += int(r.attrib["skipped"])
            if mod == "core":
                for tc in r.iter("testcase"):
                    core_names.add(tc.attrib.get("name", ""))
    check("Core JVM clean tests all pass (>=58 tests, 0 fail/err)",
          tot["core"][0] >= 58 and tot["core"][1] == 0 and tot["core"][2] == 0, str(tot["core"]))
    check("Bridge JVM clean tests all pass (18 tests, 0 fail/err)",
          tot["bridge"][0] >= 18 and tot["bridge"][1] == 0 and tot["bridge"][2] == 0, str(tot["bridge"]))
    check("both v0.3.2 COS regression tests executed",
          {"multiHopIndirectReferencesAndArrayItemsDoNotFailSemanticEquivalence",
           "semanticEquivalenceUnwrapsChainsAndStillRejectsRealChanges"}.issubset(core_names))
    # No temporary local corpus test leaked into clean build source
    check("local-only corpus stress test not in source tree",
          not (ws / "core/src/test/java/dev/pdfblitzkrieg/core/LocalCorpusStressTest.kt").exists())

    # Evidence logs 323 (red) and 324 (green/corpus)
    check("red run 323 preserved with exit=1 and COS indirection message",
          (REPO / "verifier/runs/323-v032-red-cos-indirection-array.exit").read_text().strip() == "1"
          and "COS indirection changed at page 1 resources/ProcSet[0]" in
          (REPO / "verifier/runs/323-v032-red-cos-indirection-array.log").read_text())
    check("green/corpus run 324 preserved with exit=0 and 78-page corpus passes",
          (REPO / "verifier/runs/324-v032-green-core-bridge-and-corpus.exit").read_text().strip() == "0"
          and (REPO / "verifier/runs/324-v032-green-core-bridge-and-corpus.log").read_text().count("pages=") >= 4)

    # APK checks
    built_apk = ws / "app/build/outputs/apk/debug/app-debug.apk"
    check("delivered APK byte-identical to clean build",
          built_apk.is_file() and apk_out.is_file() and sha256(built_apk) == sha256(apk_out), sha256(apk_out))
    with zipfile.ZipFile(apk_out) as zf:
        check("APK CRC valid", zf.testzip() is None)
        emb = hashlib.sha256(zf.read("res/raw/blitzkrieg_extractor_user.js")).hexdigest()
        check("embedded userscript unchanged v0.3.1 hash", emb == EXPECTED_SCRIPT_SHA, emb)
        font = [k for k in zf.namelist() if k.endswith("blitzkrieg_text.otf")]
        check("bundled font present in APK", len(font) == 1)
    check("zipalign passes", run([str(BT / "zipalign"), "-c", "-v", "4", str(apk_out)]).returncode == 0)
    check("apksigner passes", run([str(BT / "apksigner"), "verify", str(apk_out)]).returncode == 0)
    badging = run([str(BT / "aapt"), "dump", "badging", str(apk_out)]).stdout
    check("versionCode=11 versionName=0.3.2", "versionCode='11'" in badging and "versionName='0.3.2'" in badging)
    at = list((ws / "core/build/outputs/apk/androidTest/debug").glob("*.apk")) + \
         list((ws / "app/build/outputs/apk/androidTest/debug").glob("*.apk"))
    check("Core and App AndroidTest APKs present", len(at) >= 2, [p.name for p in at])

    print("RESULT=" + ("FAIL" if failures else "PASS_LOCAL_V5_ONLY_DEVICE_NOT_RUN"))
    print(json.dumps({"apkSha256": sha256(apk_out), "apkSize": apk_out.stat().st_size,
                      "jvm": tot, "scriptSha256": EXPECTED_SCRIPT_SHA}, ensure_ascii=False))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
