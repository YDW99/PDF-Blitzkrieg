#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/benchmark/results/$(date -u +%Y%m%dT%H%M%SZ)-android}"
RUN_ID="$(basename "$OUT")"
ADB="${ADB:-adb}"
mkdir -p "$OUT/device-records"

if [[ "${SKIP_BUILD:-0}" != 1 ]]; then
  (cd "$ROOT" && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
fi
if [[ "${SKIP_INSTALL:-0}" != 1 ]]; then
  "$ADB" install -r "$ROOT/app/build/outputs/apk/debug/app-debug.apk"
  "$ADB" install -r "$ROOT/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"
fi

for path in core bridge_e2e printmanager; do
  for pages in 100 300 500; do
    for temperature in cold warm; do
      for repetition in 1 2; do
        echo "[$(date -u +%FT%TZ)] $path pages=$pages $temperature repetition=$repetition"
        set +e
        "$ADB" shell am instrument -w -r \
          -e class dev.pdfblitzkrieg.benchmark.BenchmarkInstrumentedTest \
          -e path "$path" -e pages "$pages" -e temperature "$temperature" -e repetition "$repetition" -e runId "$RUN_ID" \
          dev.pdfblitzkrieg.test/androidx.test.runner.AndroidJUnitRunner > "$OUT/device-records/${path}-${pages}-${temperature}-${repetition}.instrumentation.txt" 2>&1
        status=$?
        set -e
        echo "$status" > "$OUT/device-records/${path}-${pages}-${temperature}-${repetition}.exit-code"
        if [[ $status -ne 0 && "$path" != printmanager ]]; then
          echo "Benchmark failed: $path/$pages/$temperature/$repetition" >&2
          exit "$status"
        fi
      done
    done
  done
done

REMOTE="/sdcard/Download/PDF Blitzkrieg/benchmark/$RUN_ID"
while IFS= read -r remote_file; do
  [[ -z "$remote_file" ]] && continue
  name="$(basename "$remote_file")"
  "$ADB" pull "$REMOTE/$name" "$OUT/device-records/$name" >/dev/null
done < <("$ADB" shell "find '$REMOTE' -maxdepth 1 -name '*.json' -print" | tr -d '\r')
python3 "$ROOT/benchmark/merge_results.py" "$OUT"
echo "Results: $OUT"
