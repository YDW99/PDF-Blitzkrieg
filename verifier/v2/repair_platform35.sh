#!/usr/bin/env bash
# Repair the persistent Platform 35 from an official reference without exposing
# a partially copied tree to Gradle. Run with bash; no exec bit is required.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RUN="${1:-186-v030-platform35-repair-retry}"
LOG="$ROOT/verifier/runs/$RUN.log"
EXIT_FILE="$ROOT/verifier/runs/$RUN.exit"
DIFF_FILE="$ROOT/verifier/runs/$RUN.diff"
REFERENCE="/tmp/android-sdk-reference/platforms/android-35"
PARENT="/mnt/agents/.tools/android-sdk/platforms"
TARGET="$PARENT/android-35"
STAGING="$PARENT/.android-35.v030-content-only"
BACKUP="$PARENT/.android-35.v030-incomplete-backup"

exec >"$LOG" 2>&1
finish() {
  local code=$?
  date -u +"UTC end: %Y-%m-%dT%H:%M:%SZ"
  echo "EXIT_CODE=$code"
  printf '%s\n' "$code" >"$EXIT_FILE"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

date -u +"UTC start: %Y-%m-%dT%H:%M:%SZ"
echo "COMMAND: bash verifier/v2/repair_platform35.sh $RUN"
echo 'NOTE: run 185 reached tool timeout after cp reported EAGAIN; its zero exit record is not accepted as success.'
echo 'METHOD: bounded 16-worker content copies into staging, exact parallel path/type/size/symlink/SHA-256 comparison, then rename with rollback; no ownership/permission/timestamp preservation.'
PARALLEL_TREE="$ROOT/verifier/v2/parallel_tree.py"
test -f "$PARALLEL_TREE" || exit 1

if [[ ! -d "$REFERENCE" ]]; then
  echo "ERROR: missing reference: $REFERENCE"
  exit 1
fi
python3 - "$REFERENCE" <<'PY'
from pathlib import Path
import hashlib
import os
import sys
root = Path(sys.argv[1])
counts = {'file': 0, 'directory': 0, 'symlink': 0, 'other': 0}
entries = 0
for directory, dirnames, filenames in os.walk(root, followlinks=False):
    entries += len(dirnames) + len(filenames)
    for name in dirnames + filenames:
        path = Path(directory) / name
        kind = 'symlink' if path.is_symlink() else 'directory' if path.is_dir() else 'file' if path.is_file() else 'other'
        counts[kind] += 1
expected_counts = {'file': 11163, 'directory': 2837, 'symlink': 0, 'other': 0}
print(f'REFERENCE_ENTRIES={entries} REFERENCE_KIND_COUNTS={counts}')
assert entries == 14000 and counts == expected_counts
expected_hashes = {
    'android.jar': '4566663c3876e022b4fa4ced8c8697c4ab1688267f090114fd92d027b32e619b',
    'core-for-system-modules.jar': '4279b723c69c851cea46a36d75ffd294649ec041176c0b786bafe62d1d1af1a6',
    'source.properties': '2c3764446f335ad2cc44383a0360fe247620b7c774ec100d5087771ac8ed3b28',
    'package.xml': 'a690446f0cd89781d6d8a6c8021ba090e4226f0756ae7c59573b05c4f0520cc7',
}
for relative, expected in expected_hashes.items():
    actual = hashlib.sha256((root / relative).read_bytes()).hexdigest()
    assert actual == expected, f'{relative}: {actual} != {expected}'
print('REFERENCE_SHAPE_AND_PINNED_HASHES=PASS')
PY
reference_check=$?
if [[ $reference_check -ne 0 ]]; then
  echo 'ERROR: reference shape or pinned hashes are not the verified official baseline'
  exit "$reference_check"
fi
if [[ ! -d "$TARGET" ]]; then
  echo "ERROR: missing current target: $TARGET"
  exit 1
fi
if [[ -e "$BACKUP" ]]; then
  echo "ERROR: rollback path already exists; refusing to overwrite: $BACKUP"
  exit 1
fi
if ps -eo args | grep -E 'GradleDaemon|/gradle-8\.9/bin/gradle|sdkmanager' | grep -v grep; then
  echo 'ERROR: active build or SDK process detected'
  exit 1
fi
mkdir -p "$STAGING"

copy_code=1
for attempt in $(seq 1 8); do
  echo "COPY_ATTEMPT=$attempt"
  echo "COMMAND: timeout -k 10 1800 python3 $PARALLEL_TREE copy $REFERENCE $STAGING"
  timeout -k 10 1800 python3 "$PARALLEL_TREE" copy "$REFERENCE" "$STAGING"
  copy_code=$?
  echo "COPY_EXIT=$copy_code"
  if [[ $copy_code -eq 0 ]]; then
    break
  fi
  sleep 1
done
if [[ $copy_code -ne 0 ]]; then
  echo 'ERROR: parallel copy did not complete after 8 bounded attempts'
  exit "$copy_code"
fi

compare_code=1
for attempt in $(seq 1 8); do
  echo "COMPARE_ATTEMPT=$attempt"
  echo "COMMAND: timeout -k 10 1800 python3 $PARALLEL_TREE compare $REFERENCE $STAGING > $DIFF_FILE"
  timeout -k 10 1800 python3 "$PARALLEL_TREE" compare "$REFERENCE" "$STAGING" >"$DIFF_FILE"
  compare_code=$?
  diff_lines=$(wc -l <"$DIFF_FILE")
  echo "COMPARE_EXIT=$compare_code DIFF_LINES=$diff_lines"
  if [[ $compare_code -eq 0 ]]; then
    if ! grep -q '^TREE_COMPARISON=PASS$' "$DIFF_FILE"; then
      echo 'ERROR: comparison returned zero without a PASS marker'
      exit 1
    fi
    break
  fi
  head -50 "$DIFF_FILE"
  if [[ $compare_code -ne 1 ]]; then
    sleep 1
    continue
  fi
  echo 'ERROR: staging content differs after copy completed'
  exit 1
done
if [[ $compare_code -ne 0 ]]; then
  echo 'ERROR: comparison did not complete successfully'
  exit "$compare_code"
fi
echo 'STAGING_COMPARISON=PASS'

if ps -eo args | grep -E 'GradleDaemon|/gradle-8\.9/bin/gradle|sdkmanager' | grep -v grep; then
  echo 'ERROR: build or SDK process started before replacement'
  exit 1
fi
mv "$TARGET" "$BACKUP" || exit 1
if mv "$STAGING" "$TARGET"; then
  echo 'REPLACEMENT=PASS'
else
  echo 'REPLACEMENT=FAIL; rolling back'
  mv "$BACKUP" "$TARGET"
  exit 1
fi

test -d "$TARGET" || exit 1
test -d "$BACKUP" || exit 1
test -s "$TARGET/android.jar" || exit 1
test -s "$TARGET/core-for-system-modules.jar" || exit 1
echo 'POST_REPLACEMENT_REQUIRED_FILES=PASS'
echo "TARGET=$TARGET"
echo "BACKUP=$BACKUP"
echo 'REPAIR_COMPLETE=PASS'
