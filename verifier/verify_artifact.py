#!/usr/bin/env python3
"""Strict local artifact checks; never claims device or real-site validation."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT.parent
APK = OUTPUT / "PDF-Blitzkrieg-v0.1.4-调试版.apk"
USERSCRIPT = OUTPUT / "Blitzkrieg-Extractor.user.js"
ANDROID_HOME = Path(os.environ.get("ANDROID_HOME", "/tmp/android-sdk"))
BUILD_TOOLS = ANDROID_HOME / "build-tools" / "35.0.0"


def run(command: list[str]) -> str:
    result = subprocess.run(command, cwd=ROOT, text=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=True)
    print(result.stdout, end="" if result.stdout.endswith("\n") else "\n")
    return result.stdout


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    require(APK.is_file() and USERSCRIPT.is_file(), "Final deliverables are missing")
    print(f"Artifact root: {ROOT}")
    print(f"APK: {APK} | {APK.stat().st_size} bytes | SHA-256 {digest(APK)}")
    print(f"Userscript: {USERSCRIPT} | {USERSCRIPT.stat().st_size} bytes | SHA-256 {digest(USERSCRIPT)}")

    print("\n== Clean-build result and JVM tests ==")
    build_log = (ROOT / "verifier/runs/073-v0.1.4-clean-build.log").read_text()
    require("BUILD SUCCESSFUL" in build_log, "Clean build did not succeed")
    for module in ("core", "bridge", "app"):
        suites = tests = failures = errors = skipped = 0
        for path in (ROOT / module).glob("build/test-results/testDebugUnitTest/*.xml"):
            suite = ET.parse(path).getroot()
            suites += 1
            tests += int(suite.attrib.get("tests", 0))
            failures += int(suite.attrib.get("failures", 0))
            errors += int(suite.attrib.get("errors", 0))
            skipped += int(suite.attrib.get("skipped", 0))
        print(f"{module}: suites={suites} tests={tests} failures={failures} errors={errors} skipped={skipped}")
        require(failures == 0 and errors == 0, f"{module} JVM tests failed")
        if module == "core":
            require(tests == 8 and skipped == 1, "Unexpected core test count")
        elif module == "bridge":
            require(tests == 15 and skipped == 0, "Unexpected bridge test count")
        else:
            require(suites == 0 and tests == 0, "App unit tests unexpectedly appeared; review them")
    for relative in (
        "app/build/outputs/apk/debug/app-debug.apk",
        "core/build/outputs/apk/androidTest/debug/core-debug-androidTest.apk",
        "app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk",
    ):
        require((ROOT / relative).is_file(), f"Missing built APK: {relative}")
    require(digest(APK) == digest(ROOT / "app/build/outputs/apk/debug/app-debug.apk"),
            "Delivered APK differs from the clean-build output")
    print("CLEAN_BUILD_AND_TEST_XML_CHECK=PASS")

    print("\n== APK signature ==")
    signature = run([str(BUILD_TOOLS / "apksigner"), "verify", "--verbose", "--print-certs", str(APK)])
    require("Verified using v2 scheme (APK Signature Scheme v2): true" in signature, "APK v2 signature missing")
    require("Number of signers: 1" in signature, "Unexpected signer count")
    require("d0ff148f4f17813ff3701b79fa0016349c5a1f498f30d59512ccd8ec9faabc7f" in signature,
            "Debug certificate differs from v0.1.3")
    print("V013_TO_V014_SIGNATURE_MATCH=YES")
    print("V012_TO_V014_SIGNATURE_MATCH=NO_UNINSTALL_OLD_DEBUG_BUILD_FIRST")

    print("\n== ZIP alignment ==")
    alignment = run([str(BUILD_TOOLS / "zipalign"), "-c", "-P", "16", "-v", "4", str(APK)])
    require("Verification succesful" in alignment, "ZIP alignment failed")
    print("ZIPALIGN_CHECK=PASS")

    print("\n== Package identity ==")
    badging = run([str(BUILD_TOOLS / "aapt2"), "dump", "badging", str(APK)])
    for line in badging.splitlines():
        if line.startswith(("package:", "minSdkVersion:", "targetSdkVersion:", "application-label:")):
            print(line)
    require("name='dev.pdfblitzkrieg' versionCode='5' versionName='0.1.4'" in badging,
            "Package name or version mismatch")
    require("minSdkVersion:'26'" in badging and "targetSdkVersion:'35'" in badging,
            "SDK levels mismatch")
    print("PACKAGE_IDENTITY_CHECK=PASS")

    print("\n== Userscript byte identity ==")
    copies = [
        USERSCRIPT,
        ROOT / "userscript/dist/Blitzkrieg-Extractor.user.js",
        ROOT / "app/src/main/res/raw/blitzkrieg_extractor_user.js",
    ]
    with ZipFile(APK) as archive:
        embedded = archive.read("res/raw/blitzkrieg_extractor_user.js")
    expected = USERSCRIPT.read_bytes()
    for path in copies:
        require(path.read_bytes() == expected, f"Userscript differs: {path}")
        print(f"{digest(path)}  {path}")
    require(embedded == expected, "APK embedded userscript differs")
    require(b"// @version      0.1.4" in expected, "Userscript version mismatch")
    print("DELIVERY_EQUALS_DIST=YES")
    print("DELIVERY_EQUALS_RAW=YES")
    print("EMBEDDED_USERSCRIPT_MATCH=YES")

    print("\n== Static security boundaries ==")
    production = [ROOT / module / "src/main" for module in ("core", "bridge", "app")]
    sources = [path for root in production for path in root.rglob("*.kt")]
    forbidden = [str(path) for path in sources
                 if "PrintManager" in path.read_text() or "PrintDocumentAdapter" in path.read_text()]
    require(not forbidden, f"Production print APIs found: {forbidden}")
    server = (ROOT / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt").read_text()
    auth = (ROOT / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeAuth.kt").read_text()
    require("NanoHTTPD(LOOPBACK, port)" in server and 'const val LOOPBACK = "127.0.0.1"' in server,
            "Loopback-only binding not found")
    require("MessageDigest.isEqual" in auth, "Constant-time token comparison not found")
    print("PRODUCTION_PRINT_API_SCAN=PASS")
    print("LOOPBACK_BINDING_SCAN=PASS")
    print("CONSTANT_TIME_TOKEN_SCAN=PASS")

    print("\n== Local Chromium evidence ==")
    visual = json.loads((ROOT / "verifier/runs/070-v014-browser-visual.json").read_text())
    workflow = json.loads((ROOT / "verifier/runs/071-v014-workflow.json").read_text())
    require(visual["status"] == "passed" and visual["pages"] == 3 and visual["layout"] == "visual",
            "Visual fixture check did not pass")
    require(not visual["consoleErrors"] and not visual["pageErrors"], "Unexpected visual browser errors")
    require(workflow["status"] == "passed" and workflow["userscriptVersion"] == "0.1.4",
            "Final workflow version mismatch")
    require(workflow["visual"]["sourcePages"] == 3 and workflow["article"]["sourcePages"] == 1,
            "Visual/article workflow mismatch")
    require("警告" in workflow["fallback"]["status"], "Fallback warning missing")
    require(not workflow["consoleErrors"] and not workflow["pageErrors"], "Unexpected workflow browser errors")
    print("LOCAL_CHROMIUM_VISUAL_FIXTURE=PASS_3_CONTIGUOUS_SLICES")
    print("LOCAL_CHROMIUM_WORKFLOW=PASS_VISUAL_ARTICLE_AND_WARNED_FALLBACK")
    print("MOCK_BRIDGE_ONLY=YES")

    print("\n== Explicit execution boundaries ==")
    devices = run([str(ANDROID_HOME / "platform-tools/adb"), "devices"])
    attached = [line for line in devices.splitlines()[1:]
                if len(line.split()) >= 2 and line.split()[1] == "device"]
    if attached:
        print("DEVICE_INSTRUMENTATION_EXECUTION=NOT_RUN_BY_THIS_STATIC_VERIFIER")
    else:
        print("DEVICE_INSTRUMENTATION_EXECUTION=NOT_RUN_NO_DEVICE")
    print("REAL_SOHU_VALIDATION=NOT_RUN_LIMIT_PAGE")
    print("REAL_TAMPERMONKEY_AND_ANDROID_BROWSER_VALIDATION=NOT_RUN")
    print("XBROWSER_DEVICE_VALIDATION=NOT_RUN")
    print("RESULT=PASS_FOR_STATIC_LOCAL_BROWSER_AND_ARTIFACT_CHECKS_ONLY")


if __name__ == "__main__":
    main()
