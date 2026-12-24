#!/usr/bin/env python3
"""Strict local artifact checks; never claims device or real-site validation."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from datetime import datetime
import re
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "verifier/v2"))
from source_fingerprint import tree_fingerprint

USERSCRIPT_RUN = "219-v030-userscript-current-source-rebuild"
OUTPUT = ROOT.parent
APK = OUTPUT / "PDF-Blitzkrieg-v0.3.0-调试版.apk"
USERSCRIPT = OUTPUT / "Blitzkrieg-Extractor.user.js"
ANDROID_HOME = Path(os.environ.get("ANDROID_HOME", "/mnt/agents/.tools/android-sdk"))
BUILD_TOOLS_CANDIDATES = [
    path for path in (ANDROID_HOME / "build-tools").glob("35.*")
    if path.is_dir() and all(part.isdigit() for part in path.name.split("."))
]
if not BUILD_TOOLS_CANDIDATES:
    raise RuntimeError("Build Tools 35.x is unavailable")
BUILD_TOOLS = max(
    BUILD_TOOLS_CANDIDATES,
    key=lambda path: tuple(int(part) for part in path.name.split(".")),
)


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


def require_single_line(log: str, marker: str, label: str) -> None:
    require(log.splitlines().count(marker) == 1, f"{label}: expected exactly one line: {marker}")


def newest_file_mtime(paths: list[Path]) -> float:
    files = [path for root in paths for path in ([root] if root.is_file() else root.rglob("*")) if path.is_file()]
    require(bool(files), f"No source files found for freshness check: {paths}")
    return max(path.stat().st_mtime for path in files)


def require_fresh(log_path: Path, inputs: list[Path], label: str) -> None:
    source_mtime = newest_file_mtime(inputs)
    log_mtime = log_path.stat().st_mtime
    require(log_mtime >= source_mtime,
            f"{label} log predates its inputs: log={log_mtime:.6f}, inputs={source_mtime:.6f}")
    print(f"{label}_FRESHNESS=PASS LOG_MTIME={log_mtime:.6f} INPUT_MTIME={source_mtime:.6f}")


def log_start_epoch(log: str, label: str) -> float:
    match = re.search(r"^UTC start: (\S+)$", log, re.MULTILINE)
    require(match is not None, f"{label} has no UTC start timestamp")
    return datetime.fromisoformat(match.group(1).replace("Z", "+00:00")).timestamp()


def main() -> None:
    runs = ROOT / "verifier/runs"
    processes = subprocess.run(["ps", "-eo", "pid,args"], text=True, stdout=subprocess.PIPE, check=True).stdout
    active = [
        line for line in processes.splitlines()
        if "GradleDaemon" in line or "/gradle-8.9/bin/gradle" in line or "sdkmanager" in line
        or "repair_platform35" in line or "parallel_tree.py copy" in line
        or ("rsync" in line and "android-35" in line)
    ]
    require(not active, f"Build or SDK repair is active during artifact verification: {active}")
    print("NO_ACTIVE_BUILD_OR_SDK_REPAIR=PASS")
    require(APK.is_file() and USERSCRIPT.is_file(), "Final deliverables are missing")
    print(f"Artifact root: {ROOT}")
    print(f"Build Tools: {BUILD_TOOLS}")
    print(f"APK: {APK} | {APK.stat().st_size} bytes | SHA-256 {digest(APK)}")
    print(f"Userscript: {USERSCRIPT} | {USERSCRIPT.stat().st_size} bytes | SHA-256 {digest(USERSCRIPT)}")

    print("\n== Accepted environment and clean-build result ==")
    preflight_log_path = runs / "187-v030-environment-preflight.log"
    preflight_log = preflight_log_path.read_text()
    for marker in (
        "RESULT=PASS", "ERROR_COUNT=0", "PLATFORM35_ONLY_SOURCE=0", "PLATFORM35_ONLY_TARGET=0",
        "PLATFORM35_METADATA_MISMATCH=0", "PLATFORM35_CONTENT_MISMATCH=0", "PLATFORM35_FILES_HASHED=11163",
        "PLATFORM35_SOURCE_ENTRIES=14000", "PLATFORM35_TARGET_ENTRIES=14000",
        "LOCAL_PROPERTIES_EXPECTED=sdk.dir=/mnt/agents/.tools/android-sdk", "PINNED_CRITICAL_SDK_HASHES=PASS",
    ):
        require_single_line(preflight_log, marker, "Environment preflight")
    require("PLATFORM35_HASH_SKIPPED" not in preflight_log,
            "Platform 35 hash stage was skipped")
    require((runs / "187-v030-environment-preflight.exit").read_text().strip() == "0",
            "Environment preflight exit file is not zero")
    require_fresh(preflight_log_path, [ROOT / "verifier/v2/preflight.py", ROOT / "local.properties"],
                  "ENVIRONMENT_PREFLIGHT")

    build_log_path = runs / "169-v030-final-clean-build.log"
    build_log = build_log_path.read_text()
    for marker in ("GRADLE_EXIT_CODE=0", "DELIVERABLE_COPY=PASS", "EXIT_CODE=0",
                   "LOCAL_BUILD_SDK_ANDROID_JAR_SHA256=4566663c3876e022b4fa4ced8c8697c4ab1688267f090114fd92d027b32e619b",
                   "WORKSPACE_SOURCE_FINGERPRINT_MATCH=PASS", "WORKSPACE_SOURCE_AFTER_MATCH=PASS",
                   "WORKSPACE_OUTPUT_SYNC=PASS"):
        require_single_line(build_log, marker, "Final clean build")
    require(len(re.findall(r"^BUILD SUCCESSFUL(?: in .*)?$", build_log, re.MULTILINE)) == 1,
            "Clean build success marker is missing or ambiguous")
    require("--no-build-cache" in build_log, "Clean-build command did not disable the build cache")
    require((runs / "169-v030-final-clean-build.exit").read_text().strip() == "0",
            "Final clean-build exit file is not zero")
    require(preflight_log_path.stat().st_mtime <= build_log_path.stat().st_mtime,
            "Clean build predates accepted environment preflight")
    source_inputs = [
        ROOT / module / "src" for module in ("core", "bridge", "app")
    ] + [
        ROOT / "build.gradle.kts", ROOT / "settings.gradle.kts", ROOT / "gradle.properties",
        ROOT / "core/build.gradle.kts", ROOT / "bridge/build.gradle.kts", ROOT / "app/build.gradle.kts",
    ]
    require_fresh(build_log_path, source_inputs + [ROOT / "verifier/v2/final_build.sh"], "FINAL_CLEAN_BUILD")
    current_source_fingerprint = tree_fingerprint(ROOT, source_inputs)
    require_single_line(build_log, f"SOURCE_FINGERPRINT={current_source_fingerprint}", "Final clean build")
    require_single_line(build_log, "SOURCE_FINGERPRINT_UNCHANGED=PASS", "Final clean build")
    for task in (":app:clean", ":bridge:clean", ":core:clean", ":core:verifyVisualTextFont", ":core:testDebugUnitTest",
                 ":bridge:testDebugUnitTest", ":app:testDebugUnitTest", ":app:assembleDebug",
                 ":core:assembleDebugAndroidTest", ":app:assembleDebugAndroidTest"):
        require(f"> Task {task}" in build_log, f"Clean build omitted required task: {task}")
    test_case_names: dict[str, set[str]] = {}
    for module in ("core", "bridge", "app"):
        suites = tests = failures = errors = skipped = 0
        names: set[str] = set()
        xml_paths: list[Path] = []
        for attempt in range(12):
            xml_paths = list((ROOT / module).glob("build/test-results/testDebugUnitTest/*.xml"))
            if xml_paths or module == "app":
                break
            time.sleep(2)
        for path in xml_paths:
            workspace_xml = (Path("/tmp/blitzkrieg-v030-workspace") / module / "build/test-results/testDebugUnitTest" / path.name)
            require(workspace_xml.is_file() and path.read_bytes() == workspace_xml.read_bytes(),
                    f"Copied test XML differs from isolated clean build: {path}")
            suite = ET.parse(path).getroot()
            suites += 1
            tests += int(suite.attrib.get("tests", 0))
            failures += int(suite.attrib.get("failures", 0))
            errors += int(suite.attrib.get("errors", 0))
            skipped += int(suite.attrib.get("skipped", 0))
            names.update(case.attrib.get("name", "") for case in suite.iter("testcase"))
        print(f"{module.upper()}_TEST_XML_WORKSPACE_BYTES_MATCH=PASS")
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
        "linksAndDestinationsUseTheSameAsymmetricGeometryAsVisibleElements",
        "defaultGeometryPreservesFrozenA4Baseline",
        "standardPaperAndOrientationShareExactContentFormulas",
        "acceptsMaximumMarginsWithAdequateContentOnStandardPaper",
        "pageRangesAreOneBasedMergedAndDeduplicatedWithoutExpansion",
        "droppedDestinationPagesRemoveOnlyAffectedInternalLinks",
        "parsesAndValidatesOptionalPrintGeometryForEveryContractVersion",
        "parsesStructuredV3UriFragmentsAndInternalDestination",
        "writesExactUriGeometryAndInternalDestinationWithoutAppearance",
        "landscapeLinksUseLandscapeHeightForRectanglesAndDestinations",
        "multiLineLinkWritesOneInvisibleAnnotationPerFragment",
    ):
        require(required_test in test_case_names["core"], f"Required JVM test missing from XML: {required_test}")
    build_start = log_start_epoch(build_log, "Final clean build")
    for module in ("core", "bridge", "app"):
        for xml_path in (ROOT / module).glob("build/test-results/testDebugUnitTest/*.xml"):
            require(xml_path.stat().st_mtime >= build_start - 2,
                    f"Test XML predates current clean build: {xml_path}")
    for relative in (
        "app/build/outputs/apk/debug/app-debug.apk",
        "core/build/outputs/apk/androidTest/debug/core-debug-androidTest.apk",
        "app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk",
    ):
        require((ROOT / relative).is_file(), f"Missing built APK: {relative}")
        require((ROOT / relative).stat().st_mtime >= build_start - 2,
                f"APK predates current clean build: {relative}")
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
    require("name='dev.pdfblitzkrieg' versionCode='9' versionName='0.3.0'" in badging,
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
        require(archive.testzip() is None, "APK ZIP CRC validation failed")
        embedded = archive.read("res/raw/blitzkrieg_extractor_user.js")
        require(archive.read("assets/blitzkrieg_text.otf") == font.read_bytes(),
                "APK bundled visual-text font differs from source asset")
        require(archive.read("assets/blitzkrieg_text_OFL.txt") == font_license.read_bytes(),
                "APK bundled font license differs from source asset")
    print("APK_ZIP_CRC_CHECK=PASS")
    print("BUNDLED_OFL_FONT_AND_LICENSE_MATCH=YES")
    expected = USERSCRIPT.read_bytes()
    for path in copies:
        require(path.read_bytes() == expected, f"Userscript differs: {path}")
        print(f"{digest(path)}  {path}")
    require(embedded == expected, "APK embedded userscript differs")
    require(b"// @version      0.3.0" in expected, "Userscript version mismatch")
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

    print("\n== v0.3.0 userscript build and local Chromium structured evidence ==")
    userscript_run = USERSCRIPT_RUN
    userscript_log_path = runs / f"{userscript_run}.log"
    userscript_log = userscript_log_path.read_text()
    for marker in ("NPM_CHAIN_EXIT=0", "EXPECTED_SCRIPT_HASH_EXIT=0", "EXIT_CODE=0"):
        require_single_line(userscript_log, marker, "Userscript final rebuild")
    require((runs / f"{userscript_run}.exit").read_text().strip() == "0" and
            "blitzkrieg-extractor@0.3.0 typecheck" in userscript_log and
            "blitzkrieg-extractor@0.3.0 test" in userscript_log and
            "blitzkrieg-extractor@0.3.0 build" in userscript_log,
            "Userscript final rebuild is incomplete")
    require(userscript_log_path.stat().st_mtime <= preflight_log_path.stat().st_mtime,
            "Userscript rebuild predates or postdates the accepted build chain")
    userscript_inputs = [
        ROOT / "userscript/src", ROOT / "userscript/scripts", ROOT / "userscript/test",
        ROOT / "userscript/package.json", ROOT / "userscript/package-lock.json",
        ROOT / "userscript/tsconfig.json",
    ]
    require_fresh(userscript_log_path, userscript_inputs, "USERSCRIPT_REBUILD")
    current_script_fingerprint = tree_fingerprint(ROOT, userscript_inputs)
    require_single_line(userscript_log, f"SOURCE_FINGERPRINT={current_script_fingerprint}",
                        "Userscript source fingerprint")
    script_digest = digest(USERSCRIPT)
    script_size = USERSCRIPT.stat().st_size
    for evidence in (
        f"{script_digest}  dist/Blitzkrieg-Extractor.user.js",
        f"{script_digest}  ../app/src/main/res/raw/blitzkrieg_extractor_user.js",
        f"dist/Blitzkrieg-Extractor.user.js {script_size} bytes",
        f"../app/src/main/res/raw/blitzkrieg_extractor_user.js {script_size} bytes",
    ):
        require_single_line(userscript_log, evidence, "Userscript byte binding")
    userscript_start = log_start_epoch(userscript_log, "Userscript final rebuild")
    for output in (
        ROOT / "userscript/dist/Blitzkrieg-Extractor.user.js",
        ROOT / "app/src/main/res/raw/blitzkrieg_extractor_user.js",
    ):
        require(userscript_start - 2 <= output.stat().st_mtime <= userscript_log_path.stat().st_mtime + 2,
                f"Userscript output timestamp is not bound to rebuild: {output}")
    test_matches = re.findall(r"^# (tests|pass|fail|cancelled|skipped) (\d+)$", userscript_log, re.MULTILINE)
    test_totals = {key: int(value) for key, value in test_matches}
    require(len(test_matches) == 5 and len(test_totals) == 5 and
            test_totals == {"tests": 85, "pass": 85, "fail": 0, "cancelled": 0, "skipped": 0} and
            userscript_log.splitlines().count("1..85") == 1,
            f"Userscript test totals are not one clean 85/85 block: {test_totals}")
    print(f"USERSCRIPT_TESTS={test_totals['pass']}/{test_totals['tests']}_PASS")

    structured = json.loads((runs / "structured-browser.json").read_text())
    require(structured["status"] == "passed" and structured["contractVersion"] == 3 and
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

    workflow = json.loads((runs / "v030-workflow.json").read_text())
    require(workflow["status"] == "passed" and workflow["userscriptVersion"] == "0.3.0",
            "Final workflow version mismatch")
    default = workflow["structured"]
    require(default["contractVersion"] == 3 and default["sourcePages"] >= 2 and
            default["textElements"] > 0 and default["rectElements"] > 0 and
            default["imageElements"] > 0 and default["ordinaryResourceCount"] == 1 and
            default["uriLinks"] >= 1 and default["goToLinks"] >= 1 and
            default["linkFragments"] >= default["uriLinks"] + default["goToLinks"] and
            default["destinations"] >= 1 and default["invalidPaperRejected"] is True and
            "元素保真" in default["status"], "Default structured v3 workflow or link evidence mismatch")
    expected_print = {
        "paper": "letter", "orientation": "landscape",
        "margins": {"top": 10, "right": 20, "bottom": 30, "left": 40},
        "pageRange": "1-2",
    }
    require(workflow.get("printOptionsByMode") == {
        "structured": expected_print, "article": expected_print,
        "visualCompatibility": expected_print, "fallback": expected_print,
    }, "Structured, article, visual and fallback print options differ")
    require(workflow["article"]["sourcePages"] == 1 and "正文重排" in workflow["article"]["status"],
            "Article workflow mismatch")
    require(workflow["visualCompatibility"]["contractVersion"] == 1 and
            workflow["visualCompatibility"]["sourcePages"] >= 2 and
            "整页快照" in workflow["visualCompatibility"]["status"],
            "Explicit visual v1 compatibility workflow mismatch")
    require(workflow["fallback"]["sourcePages"] == 1 and
            "正文重排" in workflow["fallback"]["status"] and "警告" in workflow["fallback"]["status"],
            "Visual failure must fall back to article with a warning")
    require(not workflow["consoleErrors"] and not workflow["pageErrors"], "Unexpected workflow browser errors")
    print("LOCAL_CHROMIUM_STRUCTURED_ELEMENTS=PASS_INDEPENDENT_ORDERED_AND_PAGE_CLIPPED")
    print("NO_DEFAULT_WHOLE_PAGE_SCREENSHOT=PASS")
    print("HIDDEN_TEXT_EXCLUSION_AND_DOM_ORDER=PASS")
    print("LOCAL_CHROMIUM_WORKFLOW=PASS_STRUCTURED_ARTICLE_EXPLICIT_VISUAL_V1_AND_WARNED_ARTICLE_FALLBACK")
    print("MOCK_BRIDGE_ONLY=YES")

    print("\n== v0.3.0 structured and cleanup implementation; test APKs compiled only ==")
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
    require('assertEquals(3, body.getJSONArray("contractVersions").getInt(2))' in cleanup_ui_test and
            'assertEquals("0.3.0", body.getString("appVersion"))' in cleanup_ui_test,
            "Health instrumentation does not check Contract v3 and app v0.3.0")
    require("structuredLayoutWritesSelectableTextAndIndependentImages" in structured_instrumentation and
            "structured-elements.pdf" in structured_instrumentation and
            "LayoutElement.Text" in structured_instrumentation and
            "LayoutElement.Image" in structured_instrumentation,
            "Structured PDF instrumentation source is incomplete")
    require("printGeometryPhysicalRangeAndLinksShareOutputCoordinates" in structured_instrumentation and
            "geometry-page-range-links.pdf" in structured_instrumentation and
            "PaperSize.LETTER" in structured_instrumentation and
            "PageOrientation.LANDSCAPE" in structured_instrumentation and
            'pageRange = "2-3"' in structured_instrumentation,
            "Geometry, physical range and link instrumentation source is incomplete")
    link_processor = (ROOT / "core/src/main/java/dev/pdfblitzkrieg/core/PdfLinkPostProcessor.kt").read_text()
    for token in ("COSName.BORDER", "expectedByPage", "PDActionURI", "PDPageFitWidthDestination",
                  "verifyNativeContent", "annotation.normalAppearanceStream"):
        require(token in link_processor, f"Exact link rewrite/readback validation is missing: {token}")
    print("STRUCTURED_AND_CLEANUP_SOURCE_PLUS_TEST_APK_COMPILE_CHECK=PASS")
    print("V030_STRUCTURED_AND_CLEANUP_DEVICE_EXECUTION=NOT_RUN")

    print("\n== Historical v0.1.5 Android visual-text acceptance (not v0.3.0 device evidence) ==")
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
    print("CURRENT_V030_STRUCTURED_PDF_AND_ALL_DEVICE_INSTRUMENTATION=NOT_RUN_ENVIRONMENT_UNAVAILABLE")
    print("ROBOLECTRIC_SHADOW_CANVAS=OPERATION_HISTORY_ONLY_NOT_REAL_PIXEL_RASTERIZATION")
    print("REAL_SOHU_VALIDATION=NOT_RUN_LIMIT_PAGE")
    print("REAL_BILIBILI_VALIDATION=NOT_RUN")
    print("REAL_TAMPERMONKEY_AND_ANDROID_BROWSER_VALIDATION=NOT_RUN")
    print("REAL_EDGE_HOST_VALIDATION=NOT_RUN")
    print("XBROWSER_DEVICE_VALIDATION=NOT_RUN")
    print("REAL_PDF_READER_URI_CLICK_AND_GOTO_NAVIGATION=NOT_RUN")
    print("DEVICE_PERFORMANCE_COMPARISON_WITH_SYSTEM_PRINT=NOT_RUN")
    print("URI_EMBEDDED_CREDENTIALS=KNOWN_LOW_PRIORITY_NOT_FIXED")
    print("DESCRIPTION_CONTROL_CHARS=KNOWN_LOW_PRIORITY_NOT_FIXED")
    print("RESULT=PASS_FOR_ARTIFACT_JVM_AND_LOCAL_CHROMIUM_CHECKS_ONLY")


if __name__ == "__main__":
    main()
