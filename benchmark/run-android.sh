#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GRADLE=${GRADLE:-/opt/gradle/gradle-8.9/bin/gradle}
ADB=${ADB:-/opt/android-sdk/platform-tools/adb}
SERIAL=${ANDROID_SERIAL:-}
export ANDROID_SERIAL="$SERIAL"
PAGES=${BENCHMARK_PAGES:-"1 10 50"}
RUN_ID=$(date -u +%Y%m%dT%H%M%SZ)
HOST_RESULTS="$ROOT/benchmark/results/$RUN_ID-android"
mkdir -p "$HOST_RESULTS"

# Build before this script on software-emulated hosts if concurrent CPU pressure destabilizes TCG.
if [[ ${SKIP_BUILD:-0} != 1 ]]; then
  "$GRADLE" -p "$ROOT" :app:assembleDebug :app:assembleDebugAndroidTest
fi
if [[ ${SKIP_INSTALL:-0} != 1 ]]; then
  "$ADB" ${SERIAL:+-s "$SERIAL"} install -r "$ROOT/app/build/outputs/apk/debug/app-debug.apk"
  "$ADB" ${SERIAL:+-s "$SERIAL"} install -r -t "$ROOT/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"
fi
"$ADB" ${SERIAL:+-s "$SERIAL"} shell rm -rf /sdcard/Android/data/dev.pdfblitzkrieg/files/benchmark

for pages in $PAGES; do
  for path in core bridge_e2e printmanager; do
    for temperature in cold warm; do
      for gc in off on; do
        id="$path-$pages-$temperature-gc-$gc"
        echo "[$RUN_ID] $id"
        "$ADB" ${SERIAL:+-s "$SERIAL"} shell am force-stop dev.pdfblitzkrieg
        "$ADB" ${SERIAL:+-s "$SERIAL"} shell am instrument -w -r \
          -e benchmarkPath "$path" -e benchmarkPages "$pages" \
          -e benchmarkTemperature "$temperature" -e benchmarkGc "$gc" \
          -e class dev.pdfblitzkrieg.benchmark.BenchmarkInstrumentedTest \
          dev.pdfblitzkrieg.test/androidx.test.runner.AndroidJUnitRunner || true
      done
    done
  done
done

"$ADB" ${SERIAL:+-s "$SERIAL"} pull /sdcard/Android/data/dev.pdfblitzkrieg/files/benchmark "$HOST_RESULTS/device-records"
python3 "$ROOT/benchmark/merge_results.py" "$HOST_RESULTS/device-records" "$HOST_RESULTS"
echo "Android benchmark records: $HOST_RESULTS"
