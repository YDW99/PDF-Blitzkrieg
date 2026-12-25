#!/usr/bin/env bash
# Strict Android benchmark runner. Individual cell failures are recorded and do not abort the matrix,
# but the script always exits non-zero if any build/cell/pull/inspector/merge step fails or the matrix is incomplete.
set -uo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
usage() {
  cat <<'EOF'
Usage: bash run-android.sh [--serial SERIAL] [--pages LIST] [--samples N]
Environment:
  ANDROID_HOME / ANDROID_SDK_ROOT   Android SDK root for default adb lookup
  JAVA_HOME                         JDK for Gradle and host PdfInspect java
  GRADLE / ADB                      Explicit tool paths (otherwise PATH / SDK lookup)
  ANDROID_SERIAL / ANDROID_SERIALS  Single serial (or comma/space list for sequential per-device runs)
  BENCHMARK_PAGES                   Positive page sizes, comma or space separated (default: 1,10,50)
  BENCHMARK_PATHS                   Comma separated automated paths: core,bridge_e2e[,print_adapter] (default: core,bridge_e2e)
  BENCH_SAMPLES / BENCHMARK_SAMPLES Samples per cell recorded with p50/p95/min/max (default: 3)
  BENCH_SEED / BENCHMARK_SEED       Deterministic matrix shuffle seed (default: 42)
  BENCHMARK_RESULTS_ROOT            Root for unique timestamp+PID+mktemp output dirs (default: benchmark/results)
  BENCHMARK_OUTPUT                  Explicit host output directory (must be unique per run or empty)
  DEVICE_BENCHMARK_DIR              Device benchmark directory (default: /sdcard/Android/data/dev.pdfblitzkrieg/files/benchmark)
  SKIP_BUILD=1 / SKIP_INSTALL=1     Skip Gradle app+runner build / adb install (host inspector is still built unless SKIP_INSPECTOR_BUILD=1)
  BENCHMARK_RUNNER_APK              Runner test APK (default: benchmark/runner/build/outputs/apk/debug/runner-debug.apk)
  BENCHMARK_INSTRUMENTATION         Instrumentation component (default: dev.pdfblitzkrieg.benchmark.runner/androidx.test.runner.AndroidJUnitRunner)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --serial) SERIAL_OVERRIDE="${2:-}"; shift 2 ;;
    --pages) PAGES_OVERRIDE="${2:-}"; shift 2 ;;
    --samples) SAMPLES_OVERRIDE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -n "${ANDROID_SERIALS:-}" && -z "${SERIAL_OVERRIDE:-}" ]]; then
  extra_args=()
  [[ -n "${PAGES_OVERRIDE:-}" ]] && extra_args+=(--pages "$PAGES_OVERRIDE")
  [[ -n "${SAMPLES_OVERRIDE:-}" ]] && extra_args+=(--samples "$SAMPLES_OVERRIDE")
  SERIAL_LIST=$(printf '%s' "$ANDROID_SERIALS" | tr ',' ' ')
  overall_rc=0
  for serial_item in $SERIAL_LIST; do
    [[ -n "$serial_item" ]] || continue
    echo "=== Running benchmark matrix on device serial: $serial_item ==="
    ANDROID_SERIAL="$serial_item" bash "${BASH_SOURCE[0]}" --serial "$serial_item" "${extra_args[@]}" || overall_rc=1
  done
  exit "$overall_rc"
fi

SERIAL="${SERIAL_OVERRIDE:-${ANDROID_SERIAL:-}}"
if [[ -n "$SERIAL" ]]; then
  export ANDROID_SERIAL="$SERIAL"
  ADB_BASE_ARGS=(-s "$SERIAL")
else
  unset ANDROID_SERIAL 2>/dev/null || true
  ADB_BASE_ARGS=()
fi

# Tool resolution: explicit env -> SDK env -> PATH.
if [[ -z "${GRADLE:-}" ]]; then
  GRADLE=$(command -v gradle 2>/dev/null || true)
fi
if [[ -z "${ADB:-}" ]]; then
  if [[ -n "${ANDROID_HOME:-}" && -x "${ANDROID_HOME}/platform-tools/adb" ]]; then
    ADB="${ANDROID_HOME}/platform-tools/adb"
  elif [[ -n "${ANDROID_SDK_ROOT:-}" && -x "${ANDROID_SDK_ROOT}/platform-tools/adb" ]]; then
    ADB="${ANDROID_SDK_ROOT}/platform-tools/adb"
  else
    ADB=$(command -v adb 2>/dev/null || true)
  fi
fi
PYTHON="${PYTHON:-$(command -v python3 2>/dev/null || true)}"
JAVA="${JAVA_HOME:+${JAVA_HOME}/bin/java}"
if [[ -z "${JAVA:-}" || ! -x "$JAVA" ]]; then
  JAVA=$(command -v java 2>/dev/null || true)
fi

for pair in "GRADLE:$GRADLE" "ADB:$ADB" "PYTHON:$PYTHON" "JAVA:$JAVA"; do
  name=${pair%%:*}; value=${pair#*:}
  if [[ -z "$value" || ! -x "$value" ]]; then
    echo "error: cannot resolve executable $name (got '$value'). Set GRADLE/ADB/JAVA_HOME/ANDROID_HOME or PATH." >&2
    exit 2
  fi
done

# Normalize pages (accept both comma and whitespace separators, reject empty segments / 0 / NaN / negatives).
PAGES_SOURCE="${PAGES_OVERRIDE:-${BENCHMARK_PAGES:-1,10,50}}"
# Reject empty comma-separated fields such as "1,,10" or trailing comma rather than silently dropping them.
if [[ "$PAGES_SOURCE" =~ ,[[:space:]]*, || "$PAGES_SOURCE" =~ ^,[[:space:]]* || "$PAGES_SOURCE" =~ ,[[:space:]]*$ ]]; then
  echo "error: BENCHMARK_PAGES contains an empty entry: '$PAGES_SOURCE'" >&2
  exit 2
fi
PAGES_NORMALIZED=$(printf '%s' "$PAGES_SOURCE" | tr ',' ' ')
declare -a PAGES_ARR=()
for token in $PAGES_NORMALIZED; do
  if [[ ! "$token" =~ ^[1-9][0-9]*$ ]] || (( token > 10000 )); then
    echo "error: invalid page count '$token' in '$PAGES_SOURCE' (expected positive integers <= 10000)" >&2
    exit 2
  fi
  already=0
  for seen in "${PAGES_ARR[@]}"; do [[ "$seen" == "$token" ]] && already=1; done
  if (( ! already )); then PAGES_ARR+=("$token"); fi
done
if (( ${#PAGES_ARR[@]} == 0 )); then
  echo "error: BENCHMARK_PAGES must specify at least one page count" >&2
  exit 2
fi
PAGES_CSV=$(IFS=,; echo "${PAGES_ARR[*]}")

PATHS_SOURCE="${BENCHMARK_PATHS:-core,bridge_e2e}"
PATHS_NORMALIZED=$(printf '%s' "$PATHS_SOURCE" | tr ',' ' ')
declare -a PATHS_ARR=()
for token in $PATHS_NORMALIZED; do
  if [[ "$token" != "core" && "$token" != "bridge_e2e" && "$token" != "print_adapter" ]]; then
    echo "error: unsupported/unattended-unsafe path '$token' in BENCHMARK_PATHS (allowed: core,bridge_e2e,print_adapter)" >&2
    exit 2
  fi
  PATHS_ARR+=("$token")
done
PATHS_CSV=$(IFS=,; echo "${PATHS_ARR[*]}")

SAMPLES="${SAMPLES_OVERRIDE:-${BENCH_SAMPLES:-${BENCHMARK_SAMPLES:-3}}}"
if [[ ! "$SAMPLES" =~ ^[1-9][0-9]*$ ]] || (( SAMPLES > 100 )); then
  echo "error: samples must be a positive integer <= 100, got '$SAMPLES'" >&2
  exit 2
fi
MATRIX_SEED="${BENCH_SEED:-${BENCHMARK_SEED:-42}}"
if [[ ! "$MATRIX_SEED" =~ ^-?[0-9]+$ ]]; then
  echo "error: matrix seed must be an integer, got '$MATRIX_SEED'" >&2
  exit 2
fi

DEVICE_DIR="${DEVICE_BENCHMARK_DIR:-/sdcard/Android/data/dev.pdfblitzkrieg/files/benchmark}"
RESULTS_ROOT="${BENCHMARK_RESULTS_ROOT:-$ROOT/benchmark/results}"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"

if [[ "${BENCHMARK_VALIDATE_ONLY:-0}" == 1 ]]; then
  echo "Validated pages=$PAGES_CSV paths=$PATHS_CSV samples=$SAMPLES seed=$MATRIX_SEED serial='${SERIAL}' gradle=$GRADLE adb=$ADB"
  exit 0
fi

if [[ -n "${BENCHMARK_OUTPUT:-}" ]]; then
  HOST_RESULTS="$BENCHMARK_OUTPUT"
  mkdir -p "$HOST_RESULTS" || { echo "error: cannot create BENCHMARK_OUTPUT" >&2; exit 2; }
else
  mkdir -p "$RESULTS_ROOT" || { echo "error: cannot create results root $RESULTS_ROOT" >&2; exit 2; }
  HOST_RESULTS=$(mktemp -d "$RESULTS_ROOT/${RUN_ID}-android.XXXXXX") || exit 2
fi
DEVICE_RECORDS="$HOST_RESULTS/device-records"
if [[ -d "$DEVICE_RECORDS" ]] && ls -A "$DEVICE_RECORDS" >/dev/null 2>&1; then
  echo "error: $DEVICE_RECORDS already exists and is not empty; refusing to mix runs" >&2
  exit 2
fi
mkdir -p "$DEVICE_RECORDS"

adb_cmd() {
  if command -v timeout >/dev/null 2>&1; then
    timeout --kill-after=10s "${ADB_TIMEOUT_SEC:-120}s" "$ADB" "${ADB_BASE_ARGS[@]}" "$@"
  else
    "$ADB" "${ADB_BASE_ARGS[@]}" "$@"
  fi
}

had_failure=0
declare -a FAILED_CELLS=()

# Capability honesty: PrintManager spooler + print UI is NOT in the automated Cartesian grid and NOT Edge Save-as-PDF.
"$PYTHON" - "$HOST_RESULTS/printmanager-capability.json" "$PAGES_CSV" <<'PY'
import json, sys, datetime
out, pages_csv = sys.argv[1], sys.argv[2]
pages = [int(x) for x in pages_csv.split(",")]
doc = {
    "capability": "printmanager",
    "status": "not_run",
    "success": False,
    "pages": pages,
    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "pipeline": "Android PrintManager + PrintSpooler + system print UI / Edge Save-as-PDF UI",
    "unattended": False,
    "edgeSaveAsPdfEquivalent": False,
    "reason": "System print UI and Edge Save-as-PDF confirmation dialogs are not unattended; direct adapter runs use benchmarkPath=print_adapter and are labelled syntheticPrintAdapter.",
}
with open(out + ".tmp", "w", encoding="utf-8") as f:
    json.dump(doc, f, ensure_ascii=False, indent=2)
import os
os.replace(out + ".tmp", out)
PY

# Deterministic seeded matrix shuffle to reduce systematic thermal/frequency drift; plan saved for audit.
if ! "$PYTHON" - "$MATRIX_SEED" "$PAGES_CSV" "$PATHS_CSV" "$HOST_RESULTS/matrix-plan.json" > "$HOST_RESULTS/matrix-order.tsv" <<'PY'
import json, random, sys
seed, pages_csv, paths_csv, plan_path = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
cells = [(p, pg, t, g) for pg in [int(x) for x in pages_csv.split(',')]
         for p in paths_csv.split(',') for t in ('cold', 'warm') for g in ('off', 'on')]
random.Random(seed).shuffle(cells)
with open(plan_path + ".tmp", "w", encoding="utf-8") as f:
    json.dump({"seed": seed, "order": [list(c) for c in cells]}, f, indent=2)
import os
os.replace(plan_path + ".tmp", plan_path)
for idx, (p, pg, t, g) in enumerate(cells):
    print(f"{idx}\t{pg}\t{p}\t{t}\t{g}")
PY
then
  echo "error: failed to generate matrix plan" >&2
  exit 2
fi

RUNNER_APK="${BENCHMARK_RUNNER_APK:-$ROOT/benchmark/runner/build/outputs/apk/debug/runner-debug.apk}"
INSTRUMENTATION_COMPONENT="${BENCHMARK_INSTRUMENTATION:-dev.pdfblitzkrieg.benchmark.runner/androidx.test.runner.AndroidJUnitRunner}"

if [[ "${SKIP_BUILD:-0}" != 1 ]]; then
  echo "[$RUN_ID] Building app and :benchmark:runner APKs..."
  if ! "$GRADLE" -p "$ROOT" :app:assembleDebug :benchmark:runner:assembleDebug; then
    echo "error: APK build failed" >&2
    had_failure=1
  fi
fi
if [[ "${SKIP_INSTALL:-0}" != 1 ]]; then
  if ! adb_cmd install -r "$ROOT/app/build/outputs/apk/debug/app-debug.apk"; then
    echo "error: app APK install failed" >&2
    had_failure=1
  fi
  if ! adb_cmd install -r -t "$RUNNER_APK"; then
    echo "error: benchmark runner APK install failed ($RUNNER_APK)" >&2
    had_failure=1
  fi
fi
if ! adb_cmd shell rm -rf "$DEVICE_DIR"; then
  echo "error: failed to clear device benchmark directory $DEVICE_DIR" >&2
  had_failure=1
fi

while IFS=$'\t' read -r index pages path temperature gc; do
  id="$path-$pages-$temperature-gc-$gc"
  echo "[$RUN_ID] ($index) $id"
  adb_cmd shell am force-stop dev.pdfblitzkrieg >/dev/null 2>&1 || true
  instrument_output=""
  instrument_rc=0
  if command -v timeout >/dev/null 2>&1; then
    instrument_output=$(timeout --kill-after=30s "${CELL_TIMEOUT_SEC:-900}s" \
      "$ADB" "${ADB_BASE_ARGS[@]}" shell am instrument -w -r \
      -e benchmarkPath "$path" -e benchmarkPages "$pages" \
      -e benchmarkTemperature "$temperature" -e benchmarkGc "$gc" \
      -e benchmarkSamples "$SAMPLES" -e benchmarkMatrixSeed "$MATRIX_SEED" -e benchmarkMatrixIndex "$index" \
      -e class dev.pdfblitzkrieg.benchmark.BenchmarkInstrumentedTest \
      "$INSTRUMENTATION_COMPONENT" 2>&1) || instrument_rc=$?
  else
    instrument_output=$("$ADB" "${ADB_BASE_ARGS[@]}" shell am instrument -w -r \
      -e benchmarkPath "$path" -e benchmarkPages "$pages" \
      -e benchmarkTemperature "$temperature" -e benchmarkGc "$gc" \
      -e benchmarkSamples "$SAMPLES" -e benchmarkMatrixSeed "$MATRIX_SEED" -e benchmarkMatrixIndex "$index" \
      -e class dev.pdfblitzkrieg.benchmark.BenchmarkInstrumentedTest \
      "$INSTRUMENTATION_COMPONENT" 2>&1) || instrument_rc=$?
  fi
  printf '%s\n' "$instrument_output"
  if (( instrument_rc != 0 )) || [[ "$instrument_output" == *FAILURES* || "$instrument_output" == *INSTRUMENTATION_FAILED* ]]; then
    echo "error: cell $id failed (instrument rc=$instrument_rc)" >&2
    FAILED_CELLS+=("$id")
    had_failure=1
  fi
done < "$HOST_RESULTS/matrix-order.tsv"

# Pull into an explicitly empty directory using '/.' to avoid nested benchmark/benchmark directories.
if ! adb_cmd pull "$DEVICE_DIR/." "$DEVICE_RECORDS/"; then
  echo "error: adb pull failed for $DEVICE_DIR" >&2
  had_failure=1
fi

# Host-side independent PDFBox audit via :benchmark:inspector application distribution.
if [[ "${SKIP_INSPECTOR_BUILD:-0}" != 1 ]]; then
  if ! "$GRADLE" -p "$ROOT" :benchmark:inspector:installDist; then
    echo "error: failed to build benchmark inspector (:benchmark:inspector:installDist)" >&2
    had_failure=1
  fi
fi
INSPECTOR_LIB_DIR=$(find "$ROOT/benchmark/inspector/build/install" -type d -name lib 2>/dev/null | head -n 1 || true)
shopt -s nullglob
PULLED_PDFS=("$DEVICE_RECORDS"/*.pdf)
shopt -u nullglob
if (( ${#PULLED_PDFS[@]} > 0 )); then
  if [[ -z "$INSPECTOR_LIB_DIR" ]]; then
    echo "error: inspector lib directory not found after installDist" >&2
    had_failure=1
  else
    for pdf in "${PULLED_PDFS[@]}"; do
      json_record="${pdf%.pdf}.json"
      expected=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["record"]["pages"])' "$json_record" 2>/dev/null || true)
      if [[ ! "$expected" =~ ^[1-9][0-9]*$ ]]; then
        echo "error: cannot read expected page count for $pdf" >&2
        had_failure=1
        continue
      fi
      audit_out="${pdf%.pdf}.pdfinspect.json"
      if "$JAVA" -cp "$INSPECTOR_LIB_DIR/*" dev.pdfblitzkrieg.benchmark.PdfInspect "$pdf" "$expected" > "$audit_out.tmp" 2>&1; then
        if mv "$audit_out.tmp" "$audit_out" && "$PYTHON" -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1], encoding="utf-8")).get("valid") is True else 1)' "$audit_out"; then
          echo "Inspector OK: $(basename "$pdf")"
        else
          echo "error: PdfInspect audit failed validation for $pdf" >&2
          had_failure=1
        fi
      else
        cat "$audit_out.tmp" >&2
        mv "$audit_out.tmp" "$audit_out" 2>/dev/null || true
        echo "error: PdfInspect failed for $pdf" >&2
        had_failure=1
      fi
    done
  fi
fi

merge_args=(--pages "$PAGES_CSV" --paths "$PATHS_CSV" --temperatures cold,warm --gc off,on)
if ! "$PYTHON" "$ROOT/benchmark/merge_results.py" "$DEVICE_RECORDS" "$HOST_RESULTS" "${merge_args[@]}"; then
  echo "error: merge_results.py reported missing/failed/invalid matrix cells" >&2
  had_failure=1
fi

"$PYTHON" - "$HOST_RESULTS/run-summary.json" "$RUN_ID" "$had_failure" "$PAGES_CSV" "$PATHS_CSV" "$SAMPLES" "$MATRIX_SEED" "${FAILED_CELLS[@]}" <<'PY'
import json, os, sys
out, run_id, had_failure = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
pages_csv, paths_csv, samples, seed = sys.argv[4:8]
failed_cells = sys.argv[8:]
doc = {
    "runId": run_id, "hadFailure": had_failure,
    "pages": [int(x) for x in pages_csv.split(',')],
    "paths": paths_csv.split(','), "samplesPerCell": int(samples), "matrixSeed": int(seed),
    "failedInstrumentationCells": failed_cells,
}
with open(out + ".tmp", "w", encoding="utf-8") as f:
    json.dump(doc, f, indent=2)
os.replace(out + ".tmp", out)
PY

echo "Android benchmark records: $HOST_RESULTS (had_failure=$had_failure)"
exit "$had_failure"
