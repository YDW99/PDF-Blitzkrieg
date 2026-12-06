#!/usr/bin/env python3
"""Strict local artifact checks; never claims device or real-site validation."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT.parent
APK = OUTPUT / "PDF-Blitzkrieg-v0.2.0-调试版.apk"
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
    build_log = (ROOT / "verifier/runs/130-v020-final-clean-build.log").read_text()
    require("BUILD SUCCESSFUL" in build_log, "Clean build did not succeed")
    require("--no-build-cache" in build_log, "Clean-build command did not disable the build cache")
    for task in (":app:clean", ":bridge:clean", ":core:clean", ":core:verifyVisualTextFont", ":core:testDebugUnitTest",
                 ":bridge:testDebugUnitTest", ":app:testDebugUnitTest", ":app:assembleDebug",
                 ":core:assembleDebugAndroidTest", ":app:assembleDebugAndroidTest"):
        require(f"> Task {task}" in build_log, f"Clean build omitted required task: {task}")
    test_case_names: dict[str, set[str]] = {}
    for module in ("core", "bridge", "app"):
        suites = tests = failures = errors = skipped = 0
        names: set[str] = set()
        for path in (ROOT / module).glob("build/test-results/testDebugUnitTest/*.xml"):
            suite = ET.parse(path).getroot()
            suites += 1
            tests += int(suite.attrib.get("tests", 0))
            failures += int(suite.attrib.get("failures", 0))
            errors += int(suite.attrib.get("errors", 0))
            skipped += int(suite.attrib.get("skipped", 0))
            names.update(case.attrib.get("name", "") for case in suite.iter("testcase"))
        test_case_names[module] = names
        print(f"{module}: suites={suites} tests={tests} failures={failures} errors={errors} skipped={skipped}")
        require(failures == 0 and errors == 0, f"{module} JVM tests failed")
        if module in ("core", "bridge"):
            require(suites > 0 and tests > 0, f"{module} JVM tests are missing")
        else:
            require(suites == 0 and tests == 0, "App unit tests unexpectedly appeared; review them")
    for required_test in (
        "structuredPageUsesIndependentOrderedDrawOperations",
        "directStructuredCallerCannotBypassGeometryValidation",
    ):
        require(required_test in test_case_names["core"], f"Structured JVM test missing from XML: {required_test}")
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
    certificate = re.search(r"Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})", signature)
    require(certificate is not None, "Debug certificate SHA-256 is missing")
    print(f"DEBUG_CERTIFICATE_SHA256={certificate.group(1)}")
    print("DEBUG_KEY_CONTINUITY=CHECK_RELEASE_NOTES_BEFORE_UPGRADING")

    print("\n== ZIP alignment ==")
    alignment = run([str(BUILD_TOOLS / "zipalign"), "-c", "-P", "16", "-v", "4", str(APK)])
    require("Verification succesful" in alignment, "ZIP alignment failed")
    print("ZIPALIGN_CHECK=PASS")

    print("\n== Package identity ==")
    badging = run([str(BUILD_TOOLS / "aapt2"), "dump", "badging", str(APK)])
    for line in badging.splitlines():
        if line.startswith(("package:", "minSdkVersion:", "targetSdkVersion:", "application-label:")):
            print(line)
    require("name='dev.pdfblitzkrieg' versionCode='8' versionName='0.2.0'" in badging,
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
    require(b"// @version      0.2.0" in expected, "Userscript version mismatch")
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

    print("\n== v0.2.0 userscript build and local Chromium structured evidence ==")
    runs = ROOT / "verifier/runs"
    userscript_log = (runs / "129-v020-userscript-clean-build.log").read_text()
    require("blitzkrieg-extractor@0.2.0 typecheck" in userscript_log and
            "blitzkrieg-extractor@0.2.0 test" in userscript_log and
            "blitzkrieg-extractor@0.2.0 build" in userscript_log,
            "Userscript typecheck, test or release build is missing")
    test_totals = {key: int(value) for key, value in
                   re.findall(r"^# (tests|pass|fail|cancelled|skipped) (\d+)$", userscript_log, re.MULTILINE)}
    require(test_totals.get("tests", 0) > 0 and test_totals.get("tests") == test_totals.get("pass") and
            test_totals.get("fail") == 0 and test_totals.get("cancelled") == 0 and
            test_totals.get("skipped") == 0, f"Userscript test totals are not a clean pass: {test_totals}")
    print(f"USERSCRIPT_TESTS={test_totals['pass']}/{test_totals['tests']}_PASS")

    structured = json.loads((runs / "structured-browser.json").read_text())
    require(structured["status"] == "passed" and structured["contractVersion"] == 2 and
            structured["layout"] == "structured" and structured["sourcePages"] == 2,
            "Structured Chromium contract or pagination mismatch")
    counts = structured["elementCounts"]
    require(counts["rect"] >= 1 and counts["text"] >= 1 and counts["image"] >= 4 and
            counts["role:image"] == 1 and counts["role:icon"] == 1 and counts["role:fallback"] == 2,
            "Independent rect, text, image, icon or local fallback evidence is missing")
    require(structured["legacyWholePageImageBlocks"] == 0 and
            structured["localResourcesBoundedToOwnRegions"] is True,
            "Structured capture regressed to whole-page or oversized raster resources")
    require(structured["hiddenTextExcluded"] is True and structured["domOrderRetained"] is True,
            "Hidden-text exclusion or DOM ordering failed")
    cross_page = structured["crossPageImages"]
    require(len(cross_page) == 2 and cross_page[0]["ref"] == cross_page[1]["ref"] and
            cross_page[0]["width"] == cross_page[1]["width"] and
            cross_page[0]["height"] == cross_page[1]["height"] and cross_page[1]["y"] < 0,
            "Cross-page image geometry was rescaled or duplicated incorrectly")
    require(not structured["consoleErrors"] and not structured["pageErrors"],
            "Unexpected structured Chromium errors")

    workflow = json.loads((runs / "v020-workflow.json").read_text())
    require(workflow["status"] == "passed" and workflow["userscriptVersion"] == "0.2.0",
            "Final workflow version mismatch")
    default = workflow["structured"]
    require(default["contractVersion"] == 2 and default["sourcePages"] == 3 and
            default["textElements"] > 0 and default["rectElements"] > 0 and
            default["imageElements"] > 0 and default["ordinaryResourceCount"] == 1 and
            "元素保真" in default["status"], "Default structured workflow mismatch")
    require(workflow["article"]["sourcePages"] == 1 and "正文重排" in workflow["article"]["status"],
            "Article workflow mismatch")
    require(workflow["visualCompatibility"]["contractVersion"] == 1 and
            workflow["visualCompatibility"]["sourcePages"] == 3 and
            "整页快照" in workflow["visualCompatibility"]["status"],
            "Explicit visual v1 compatibility workflow mismatch")
    require(workflow["fallback"]["sourcePages"] == 1 and
            "正文重排" in workflow["fallback"]["status"] and "警告" in workflow["fallback"]["status"],
            "Structured failure must fall back to article with a warning")
    require(not workflow["consoleErrors"] and not workflow["pageErrors"], "Unexpected workflow browser errors")
    print("LOCAL_CHROMIUM_STRUCTURED_ELEMENTS=PASS_INDEPENDENT_ORDERED_AND_PAGE_CLIPPED")
    print("NO_DEFAULT_WHOLE_PAGE_SCREENSHOT=PASS")
    print("HIDDEN_TEXT_EXCLUSION_AND_DOM_ORDER=PASS")
    print("LOCAL_CHROMIUM_WORKFLOW=PASS_STRUCTURED_ARTICLE_EXPLICIT_VISUAL_V1_AND_WARNED_ARTICLE_FALLBACK")
    print("MOCK_BRIDGE_ONLY=YES")

    print("\n== v0.2.0 structured and cleanup implementation; test APKs compiled only ==")
    activity = (ROOT / "app/src/main/java/dev/pdfblitzkrieg/MainActivity.kt").read_text()
    output_store = (ROOT / "app/src/main/java/dev/pdfblitzkrieg/OutputStore.kt").read_text()
    cleanup_ui_test = (ROOT / "app/src/androidTest/java/dev/pdfblitzkrieg/AppUiTest.kt").read_text()
    cleanup_store_test = (ROOT / "app/src/androidTest/java/dev/pdfblitzkrieg/OutputStoreInstrumentedTest.kt").read_text()
    structured_instrumentation = (ROOT / "core/src/androidTest/java/dev/pdfblitzkrieg/core/PdfForgeInstrumentedTest.kt").read_text()
    require("清理临时文件" in activity and "cleanupTemporaryFiles" in activity and
            "跳过活动输出" in activity, "Visible cleanup action or result feedback is missing")
    require("activeOutputs" in output_store and "skippedActive" in output_store and
            "cleanupTemporaryFiles" in output_store and "canonicalPath" in output_store,
            "Active-output or canonical cleanup protection is missing")
    for test_name in (
        "activePendingOutputSurvivesAutomaticAndManualCleanup",
        "manualCleanupRemovesOnlyPrivateCacheContents",
        "orphanCleanupDeletesOnlyPendingAndNeverCommittedPdf",
    ):
        require(test_name in cleanup_store_test, f"Missing cleanup instrumentation source: {test_name}")
    require("ui-cleanup-test.bin" in cleanup_ui_test and "清理临时文件" in cleanup_ui_test,
            "Cleanup UI instrumentation source is missing")
    require('assertEquals(2, body.getJSONArray("contractVersions").getInt(1))' in cleanup_ui_test and
            'assertEquals("0.2.0", body.getString("appVersion"))' in cleanup_ui_test,
            "Health instrumentation does not check Contract v2 and app v0.2.0")
    require("structuredLayoutWritesSelectableTextAndIndependentImages" in structured_instrumentation and
            "structured-elements.pdf" in structured_instrumentation and
            "LayoutElement.Text" in structured_instrumentation and
            "LayoutElement.Image" in structured_instrumentation,
            "Structured PDF instrumentation source is incomplete")
    print("STRUCTURED_AND_CLEANUP_SOURCE_PLUS_TEST_APK_COMPILE_CHECK=PASS")
    print("V020_STRUCTURED_AND_CLEANUP_DEVICE_EXECUTION=NOT_RUN")

    print("\n== Historical v0.1.5 Android visual-text acceptance (not v0.2.0 device evidence) ==")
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
    print("HISTORICAL_V015_ANDROID_10_API29_TWO_INSTRUMENTATION_TESTS=PASS")
    print("HISTORICAL_V015_DEVICE_AND_HOST_VISUAL_PIXEL_COMPARISON=IDENTICAL")
    print("HISTORICAL_V015_STRICT_CJK_AND_ENGLISH_EXTRACTION=PASS")
    print("HISTORICAL_V015_DIRECT_GEOMETRY_BYPASS_REJECTION=PASS")
    print("REAL_PDF_READER_MOUSE_OR_TOUCH_SELECTION=NOT_RUN")

    print("\n== Explicit execution boundaries ==")
    x86_log = (runs / "122-v016-emulator-boot.log").read_text()
    arm_log = (runs / "123-v016-arm64-emulator.log").read_text()
    require("x86_64 emulation currently requires hardware acceleration" in x86_log,
            "Expected x86_64 no-acceleration failure evidence is missing")
    require("CPU Architecture 'arm64' is not supported by the QEMU2 emulator on x86_64 host" in arm_log,
            "Expected ARM64 cross-architecture failure evidence is missing")
    print("HISTORICAL_FONT_EVIDENCE=HASH_VERIFIED_BUT_NOT_CURRENT_VERSION_DEVICE_REGRESSION")
    print("CURRENT_V020_STRUCTURED_PDF_AND_ALL_DEVICE_INSTRUMENTATION=NOT_RUN_ENVIRONMENT_UNAVAILABLE")
    print("ROBOLECTRIC_SHADOW_CANVAS=OPERATION_HISTORY_ONLY_NOT_REAL_PIXEL_RASTERIZATION")
    print("REAL_SOHU_VALIDATION=NOT_RUN_LIMIT_PAGE")
    print("REAL_BILIBILI_VALIDATION=NOT_RUN")
    print("REAL_TAMPERMONKEY_AND_ANDROID_BROWSER_VALIDATION=NOT_RUN")
    print("XBROWSER_DEVICE_VALIDATION=NOT_RUN")
    print("RESULT=PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY")


if __name__ == "__main__":
    main()
