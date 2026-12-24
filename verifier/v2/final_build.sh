#!/usr/bin/env bash
# Run v0.3.0 clean build in a local /tmp workspace with an identical local SDK platform.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUN="169-v030-final-clean-build"
LOG="$ROOT/verifier/runs/$RUN.log"
EXIT_FILE="$ROOT/verifier/runs/$RUN.exit"
PREFLIGHT_EXIT="${1:-$ROOT/verifier/runs/187-v030-environment-preflight.exit}"
JDK="/mnt/agents/.tools/jdk-17"
PERSISTENT_SDK="/mnt/agents/.tools/android-sdk"
BUILD_SDK="/tmp/blitzkrieg-v030-android-sdk"
WORKSPACE="/tmp/blitzkrieg-v030-workspace"
GRADLE="/mnt/agents/.tools/gradle-8.9/bin/gradle"
APK_TARGET="$ROOT/../PDF-Blitzkrieg-v0.3.0-调试版.apk"
SCRIPT_SOURCE="$ROOT/userscript/dist/Blitzkrieg-Extractor.user.js"
SCRIPT_TARGET="$ROOT/../Blitzkrieg-Extractor.user.js"
FINGERPRINT_TOOL="$ROOT/verifier/v2/source_fingerprint.py"
USERSCRIPT_RUN="219-v030-userscript-current-source-rebuild"
USERSCRIPT_EXIT="$ROOT/verifier/runs/$USERSCRIPT_RUN.exit"

rm -f "$EXIT_FILE"
if ! exec >"$LOG" 2>&1; then
  echo "FATAL: could not open build log: $LOG" >&2
  exit 1
fi
finish() {
  local code=$?
  date -u +"UTC end: %Y-%m-%dT%H:%M:%SZ"
  echo "EXIT_CODE=$code"
  printf '%s\n' "$code" >"$EXIT_FILE.tmp" && mv "$EXIT_FILE.tmp" "$EXIT_FILE"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

date -u +"UTC start: %Y-%m-%dT%H:%M:%SZ"
echo "PREFLIGHT_EXIT_FILE=$PREFLIGHT_EXIT"
if [[ ! -f "$PREFLIGHT_EXIT" ]] || [[ "$(cat "$PREFLIGHT_EXIT")" != "0" ]]; then
  echo 'ERROR: accepted environment preflight is missing or failed'
  exit 1
fi
if ps -eo args | grep -E 'GradleDaemon|/gradle-8\.9/bin/gradle|sdkmanager|repair_platform35|parallel_tree.py|aapt2' | grep -v -E 'grep|final_build\.sh'; then
  echo 'ERROR: another build, SDK installation or Platform 35 repair is active'
  exit 1
fi
if [[ ! -f "$USERSCRIPT_EXIT" ]] || [[ "$(cat "$USERSCRIPT_EXIT")" != "0" ]]; then
  echo 'ERROR: current-source userscript rebuild is missing or failed'
  exit 1
fi
for path in "$JDK/bin/java" "$JDK/bin/javac" "$JDK/bin/jlink" "$JDK/bin/jmod" "$GRADLE" \
  "$PERSISTENT_SDK/platforms/android-35/android.jar" "$FINGERPRINT_TOOL" "$SCRIPT_SOURCE"; do
  if [[ ! -f "$path" ]]; then
    echo "ERROR: missing required build input: $path"
    exit 1
  fi
done

export JAVA_HOME="$JDK"
export PATH="$JDK/bin:$(dirname "$GRADLE"):$PATH"
cd "$ROOT" || exit 1

userscript_sources=(
  "$ROOT/userscript/src" "$ROOT/userscript/scripts" "$ROOT/userscript/test"
  "$ROOT/userscript/package.json" "$ROOT/userscript/package-lock.json" "$ROOT/userscript/tsconfig.json"
)
script_fingerprint="$(python3 "$FINGERPRINT_TOOL" "$ROOT" "${userscript_sources[@]}")" || exit 1
python3 -c 'import re,sys; assert re.fullmatch(r"[0-9a-f]{64}", sys.argv[1])' "$script_fingerprint" || exit 1
grep -q "^SOURCE_FINGERPRINT=$script_fingerprint$" "$ROOT/verifier/runs/$USERSCRIPT_RUN.log" || exit 1
source_inputs=(
  "$ROOT/core/src" "$ROOT/bridge/src" "$ROOT/app/src"
  "$ROOT/build.gradle.kts" "$ROOT/settings.gradle.kts" "$ROOT/gradle.properties"
  "$ROOT/core/build.gradle.kts" "$ROOT/bridge/build.gradle.kts" "$ROOT/app/build.gradle.kts"
)
source_before="$(python3 "$FINGERPRINT_TOOL" "$ROOT" "${source_inputs[@]}")" || exit 1
python3 -c 'import re,sys; assert re.fullmatch(r"[0-9a-f]{64}", sys.argv[1])' "$source_before" || exit 1
echo "SOURCE_FINGERPRINT_BEFORE=$source_before"
echo "USERSCRIPT_SOURCE_FINGERPRINT=$script_fingerprint"

echo "BUILD_WORKSPACE=$WORKSPACE"
echo "BUILD_LOCAL_SDK=$BUILD_SDK"
python3 - "$ROOT" "$WORKSPACE" "$BUILD_SDK" "$PERSISTENT_SDK" <<'PY'
from pathlib import Path
import hashlib, shutil, sys, os
root, workspace, build_sdk, persistent_sdk = map(Path, sys.argv[1:])
reference_platform = Path('/tmp/android-sdk-reference/platforms/android-35')
platform_tools_reference = Path('/tmp/platform-tools-reference/platform-tools')
for required in (reference_platform, platform_tools_reference):
    if not required.is_dir():
        raise SystemExit(f'missing local SDK source: {required}')
for path in (workspace, build_sdk):
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True, exist_ok=False)

ignore_names = {'build', '.gradle', '.kotlin', 'node_modules', 'results', '.playwright-cli', '__pycache__'}
def ignore(directory, names):
    return [name for name in names if name in ignore_names]

for name in ('build.gradle.kts', 'settings.gradle.kts', 'gradle.properties'):
    shutil.copy2(root / name, workspace / name)
for directory in ('app', 'bridge', 'core', 'benchmark'):
    shutil.copytree(root / directory, workspace / directory, ignore=ignore)
(workspace / 'local.properties').write_text(f'sdk.dir={build_sdk}\n')
print('WORKSPACE_COPY=PASS', flush=True)

shutil.copytree(reference_platform, build_sdk / 'platforms' / 'android-35')
shutil.copytree(platform_tools_reference, build_sdk / 'platform-tools', copy_function=shutil.copy2)
shutil.copytree(persistent_sdk / 'build-tools' / '35.0.0', build_sdk / 'build-tools' / '35.0.0', copy_function=shutil.copy2)
if (persistent_sdk / 'licenses').is_dir():
    shutil.copytree(persistent_sdk / 'licenses', build_sdk / 'licenses', copy_function=shutil.copy2)
print('LOCAL_SDK_COPY=PASS', flush=True)

jar = build_sdk / 'platforms' / 'android-35' / 'android.jar'
jar_hash = hashlib.sha256(jar.read_bytes()).hexdigest()
expected = '4566663c3876e022b4fa4ced8c8697c4ab1688267f090114fd92d027b32e619b'
assert jar_hash == expected
print(f'LOCAL_BUILD_SDK_ANDROID_JAR_SHA256={jar_hash}', flush=True)
for tool in ('aapt2', 'd8'):
    path = build_sdk / 'build-tools' / '35.0.0' / tool
    assert path.is_file() and os.access(path, os.X_OK), f'missing executable {path}'
assert os.access(build_sdk / 'platform-tools' / 'adb', os.X_OK)
print('LOCAL_BUILD_SDK_TOOLS=PASS', flush=True)
PY
[[ $? -eq 0 ]] || exit 1

workspace_inputs=()
for path in "${source_inputs[@]}"; do
  workspace_inputs+=("$WORKSPACE/${path#$ROOT/}")
done
workspace_before="$(python3 "$FINGERPRINT_TOOL" "$WORKSPACE" "${workspace_inputs[@]}")" || exit 1
if [[ "$workspace_before" != "$source_before" ]]; then
  echo 'ERROR: isolated workspace source fingerprint differs from original workspace'
  exit 1
fi
echo 'WORKSPACE_SOURCE_FINGERPRINT_MATCH=PASS'

export ANDROID_HOME="$BUILD_SDK"
export ANDROID_SDK_ROOT="$BUILD_SDK"
export PATH="$JAVA_HOME/bin:$(dirname "$GRADLE"):$PATH"
cd "$WORKSPACE" || exit 1

echo "JAVA_HOME=$JAVA_HOME"
echo "ANDROID_HOME=$ANDROID_HOME"
command=(
  "$GRADLE"
  :app:clean :bridge:clean :core:clean
  :core:verifyVisualTextFont
  :core:testDebugUnitTest
  :bridge:testDebugUnitTest
  :app:testDebugUnitTest
  :app:assembleDebug
  :core:assembleDebugAndroidTest
  :app:assembleDebugAndroidTest
  -Pkotlin.compiler.execution.strategy=in-process
  --no-build-cache --console=plain --no-daemon
)
echo "COMMAND: ${command[*]}"
"${command[@]}"
build_code=$?
echo "GRADLE_EXIT_CODE=$build_code"
if [[ $build_code -ne 0 ]]; then
  exit "$build_code"
fi

source_after="$(python3 "$FINGERPRINT_TOOL" "$ROOT" "${source_inputs[@]}")" || exit 1
workspace_after="$(python3 "$FINGERPRINT_TOOL" "$WORKSPACE" "${workspace_inputs[@]}")" || exit 1
script_after="$(python3 "$FINGERPRINT_TOOL" "$ROOT" "${userscript_sources[@]}")" || exit 1
if [[ "$source_before" != "$source_after" ]] || [[ "$source_before" != "$workspace_after" ]] || [[ "$script_fingerprint" != "$script_after" ]]; then
  echo 'ERROR: source inputs changed during final clean build'
  exit 1
fi
echo "SOURCE_FINGERPRINT=$source_after"
echo 'SOURCE_FINGERPRINT_UNCHANGED=PASS'
echo 'WORKSPACE_SOURCE_AFTER_MATCH=PASS'

cd "$ROOT" || exit 1
APK_SOURCE="$WORKSPACE/app/build/outputs/apk/debug/app-debug.apk"
CORE_TEST_APK="$WORKSPACE/core/build/outputs/apk/androidTest/debug/core-debug-androidTest.apk"
APP_TEST_APK="$WORKSPACE/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"
for path in "$APK_SOURCE" "$SCRIPT_SOURCE" "$CORE_TEST_APK" "$APP_TEST_APK"; do
  if [[ ! -f "$path" ]]; then
    echo "ERROR: expected build output missing: $path"
    exit 1
  fi
done

for module in core bridge app; do
  xml_dir="$WORKSPACE/$module/build/test-results/testDebugUnitTest"
  if [[ -d "$xml_dir" ]]; then
    rm -rf "$ROOT/$module/build/test-results/testDebugUnitTest"
    mkdir -p "$ROOT/$module/build/test-results" || exit 1
    cp -r "$xml_dir" "$ROOT/$module/build/test-results/" || exit 1
  fi
done
rm -rf "$ROOT/app/build/outputs" "$ROOT/core/build/outputs/apk" || exit 1
mkdir -p "$ROOT/app/build/outputs/apk/debug" "$ROOT/core/build/outputs/apk/androidTest/debug" \
  "$ROOT/app/build/outputs/apk/androidTest/debug" || exit 1
cp "$APK_SOURCE" "$ROOT/app/build/outputs/apk/debug/app-debug.apk" || exit 1
cp "$CORE_TEST_APK" "$ROOT/core/build/outputs/apk/androidTest/debug/core-debug-androidTest.apk" || exit 1
cp "$APP_TEST_APK" "$ROOT/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk" || exit 1
echo 'WORKSPACE_OUTPUT_SYNC=PASS'

cp "$APK_SOURCE" "$APK_TARGET.tmp" || exit 1
mv "$APK_TARGET.tmp" "$APK_TARGET" || exit 1
cp "$SCRIPT_SOURCE" "$SCRIPT_TARGET.tmp" || exit 1
mv "$SCRIPT_TARGET.tmp" "$SCRIPT_TARGET" || exit 1
sha256sum "$APK_SOURCE" "$APK_TARGET" "$SCRIPT_SOURCE" "$SCRIPT_TARGET" || exit 1
stat -c '%n %s bytes' "$APK_TARGET" "$SCRIPT_TARGET" || exit 1
echo 'DELIVERABLE_COPY=PASS'
