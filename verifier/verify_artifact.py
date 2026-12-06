#!/usr/bin/env python3
"""Strict local artifact checks; never claims device or real-site validation."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT.parent
APK = OUTPUT / "PDF-Blitzkrieg-v0.1.5-调试版.apk"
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
    build_log = (ROOT / "verifier/runs/114-v0.1.5-final-clean-build.log").read_text()
    require("BUILD SUCCESSFUL" in build_log, "Clean build did not succeed")
    require("226f23081eba18a9ed9ba1b2833216234dda0ee5e82fd4c821817b45cdc4805b" in build_log,
            "Clean-build font input hash is missing")
    for task in (":app:clean", ":bridge:clean", ":core:clean", ":core:verifyVisualTextFont", ":core:testDebugUnitTest",
                 ":bridge:testDebugUnitTest", ":app:assembleDebug", ":core:assembleDebugAndroidTest",
                 ":app:assembleDebugAndroidTest"):
        require(f"> Task {task}" in build_log, f"Clean build omitted required task: {task}")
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
            require(tests == 16 and skipped == 1, "Unexpected core test count")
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
    require("Signer #1 certificate DN: C=US, O=Android, CN=Android Debug" in signature,
            "Artifact is not signed by an Android debug certificate")
    print("V013_V014_TO_V015_SIGNATURE_MATCH=NO_UNINSTALL_OLD_DEBUG_BUILD_FIRST")
    print("V012_TO_V015_SIGNATURE_MATCH=NO_UNINSTALL_OLD_DEBUG_BUILD_FIRST")

    print("\n== ZIP alignment ==")
    alignment = run([str(BUILD_TOOLS / "zipalign"), "-c", "-P", "16", "-v", "4", str(APK)])
    require("Verification succesful" in alignment, "ZIP alignment failed")
    print("ZIPALIGN_CHECK=PASS")

    print("\n== Package identity ==")
    badging = run([str(BUILD_TOOLS / "aapt2"), "dump", "badging", str(APK)])
    for line in badging.splitlines():
        if line.startswith(("package:", "minSdkVersion:", "targetSdkVersion:", "application-label:")):
            print(line)
    require("name='dev.pdfblitzkrieg' versionCode='6' versionName='0.1.5'" in badging,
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
    font = ROOT / "core/src/main/assets/blitzkrieg_text.otf"
    font_license = ROOT / "core/src/main/assets/blitzkrieg_text_OFL.txt"
    font_metadata = json.loads((ROOT / "core/tools/visual_text_font_source.json").read_text())
    require(font_metadata["outputFamily"] == "Blitzkrieg Text", "Unexpected visual-text font family")
    require(font_metadata["outputSha256"] == digest(font), "Font source metadata hash mismatch")
    require("SIL OPEN FONT LICENSE" in font_license.read_text().upper(), "Font OFL license is missing")
    require(not (ROOT / "core/src/androidTest/java/dev/pdfblitzkrieg/core/VisualTextFontProbeInstrumentedTest.kt").exists(),
            "Temporary external-font probe returned to the test suite")
    with ZipFile(APK) as archive:
        embedded = archive.read("res/raw/blitzkrieg_extractor_user.js")
        require(archive.read("assets/blitzkrieg_text.otf") == font.read_bytes(),
                "APK bundled visual-text font differs from source asset")
        require(archive.read("assets/blitzkrieg_text_OFL.txt") == font_license.read_bytes(),
                "APK bundled font license differs from source asset")
    print("BUNDLED_OFL_FONT_AND_LICENSE_MATCH=YES")
    expected = USERSCRIPT.read_bytes()
    for path in copies:
        require(path.read_bytes() == expected, f"Userscript differs: {path}")
        print(f"{digest(path)}  {path}")
    require(embedded == expected, "APK embedded userscript differs")
    require(b"// @version      0.1.5" in expected, "Userscript version mismatch")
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

    print("\n== Local Chromium visual text evidence ==")
    runs = ROOT / "verifier/runs"
    visual = json.loads((runs / "076-v015-browser-visual.json").read_text())
    workflow = json.loads((runs / "077-v015-workflow.json").read_text())
    require(visual["status"] == "passed" and visual["pages"] == 3 and visual["layout"] == "visual",
            "Visual fixture check did not pass")
    require(visual["textRuns"] == 48 and visual["wrappedLineBoxes"] == 2,
            "Real line-box collection mismatch")
    require(visual["hiddenTextExcluded"] is True, "Hidden text was not excluded")
    cross_slice = visual["crossSlice"]
    require(len(cross_slice["matches"]) == 1 and not cross_slice["warnings"],
            "Cross-slice text is not unique")
    require(visual["textBudget"]["truncated"] is True and visual["textBudget"]["acceptedRuns"] == 2_000,
            "Visual text budget was not enforced")
    require(any("可选择文本层已按上限截断" in warning for warning in visual["resourceFailure"]["warnings"]),
            "Visual text truncation warning is missing")
    require(not visual["consoleErrors"] and not visual["pageErrors"], "Unexpected visual browser errors")
    require(workflow["status"] == "passed" and workflow["userscriptVersion"] == "0.1.5",
            "Final workflow version mismatch")
    require(workflow["visual"]["sourcePages"] == 3 and workflow["visual"]["textRuns"] == 48,
            "Visual workflow mismatch")
    require(workflow["article"]["sourcePages"] == 1, "Article workflow mismatch")
    require("警告" in workflow["fallback"]["status"], "Fallback warning missing")
    require(not workflow["consoleErrors"] and not workflow["pageErrors"], "Unexpected workflow browser errors")
    print("LOCAL_CHROMIUM_VISUAL_FIXTURE=PASS_3_SLICES_48_TEXT_RUNS")
    print("HIDDEN_TEXT_EXCLUSION_AND_CROSS_SLICE_UNIQUENESS=PASS")
    print("PER_SLICE_TEXT_BUDGET_AND_WARNING=PASS")
    print("LOCAL_CHROMIUM_WORKFLOW=PASS_VISUAL_ARTICLE_AND_WARNED_FALLBACK")
    print("MOCK_BRIDGE_ONLY=YES")

    print("\n== Executed Android visual-text acceptance ==")
    instrument = (runs / "103-v0.1.5-bundled-font-instrumentation.log").read_text()
    require("emulator-5554" in instrument and "\n10\n29\n1\n" in instrument,
            "Android 10 / API 29 boot evidence is missing")
    require(instrument.count("OK (1 test)") == 2 and "INSTRUMENT_EXIT_CODES=0,0" in instrument,
            "Both visual-text instrumentation tests did not pass")
    require("visualTextLayerPreservesPixelsAndWritesExtractableTextObjects" in instrument and
            "directVisualTextCallerCannotBypassGeometryValidation" in instrument,
            "Required instrumentation test names are missing")
    evidence = json.loads((runs / "104-v0.1.5-bundled-font-independent-verification.json").read_text())
    require(evidence["status"] == "PASS" and evidence["deviceBitmapSameAs"].startswith("PASS"),
            "Device pixel comparison did not pass")
    require(evidence["hostPixelComparison"] == "IDENTICAL", "Host pixel comparison did not pass")
    require(evidence["realPdfReaderSelection"] == "NOT RUN", "Reader selection boundary was changed")
    text_pdf = runs / "104-v0.1.5-bundled-font-visual-text-layer.pdf"
    image_pdf = runs / "104-v0.1.5-bundled-font-visual-image-only.pdf"
    for name in (text_pdf.name, image_pdf.name):
        path = runs / name
        require(path.stat().st_size == evidence[name]["bytes"] and digest(path) == evidence[name]["sha256"],
                f"Device PDF evidence hash mismatch: {name}")
    with tempfile.TemporaryDirectory(prefix="blitzkrieg-verify-") as directory:
        extracted_path = Path(directory) / "visual-text.txt"
        with extracted_path.open("w") as extracted:
            subprocess.run(["pdftotext", str(text_pdf), "-"], cwd=ROOT, text=True,
                           stdout=extracted, stderr=subprocess.PIPE, check=True)
        extracted = extracted_path.read_text()
        require(extracted.count("可选中文文本") == 1, "CJK extraction is incorrect")
        require(extracted.count("Selectable English") == 1, "English extraction is incorrect")
        require(extracted.index("可选中文文本") < extracted.index("Selectable English"),
                "Extracted text order is incorrect")
        require("⽂" not in extracted and "\u2f42" not in extracted,
                "Kangxi radical replaced U+6587")
        text_image = Image.open(runs / "104-v0.1.5-bundled-font-text-render.png").convert("RGB")
        image_image = Image.open(runs / "104-v0.1.5-bundled-font-image-render.png").convert("RGB")
        require(text_image.size == image_image.size and
                ImageChops.difference(text_image, image_image).getbbox() is None,
                "Independent rendered pixels differ")
    print("ANDROID_10_API29_TWO_INSTRUMENTATION_TESTS=PASS")
    print("DEVICE_AND_HOST_VISUAL_PIXEL_COMPARISON=IDENTICAL")
    print("STRICT_CJK_AND_ENGLISH_EXTRACTION=PASS")
    print("DIRECT_GEOMETRY_BYPASS_REJECTION=PASS")
    print("REAL_PDF_READER_MOUSE_OR_TOUCH_SELECTION=NOT_RUN")

    print("\n== Explicit execution boundaries ==")
    print("DEVICE_EVIDENCE_ABOVE=EXECUTED_SEPARATELY_AND_HASH_VERIFIED_HERE")
    print("REAL_SOHU_VALIDATION=NOT_RUN_LIMIT_PAGE")
    print("REAL_BILIBILI_VALIDATION=NOT_RUN")
    print("REAL_TAMPERMONKEY_AND_ANDROID_BROWSER_VALIDATION=NOT_RUN")
    print("XBROWSER_DEVICE_VALIDATION=NOT_RUN")
    print("RESULT=PASS_FOR_ARTIFACT_JVM_LOCAL_CHROMIUM_AND_RECORDED_ANDROID_CHECKS_ONLY")


if __name__ == "__main__":
    main()
