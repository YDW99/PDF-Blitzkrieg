#!/usr/bin/env python3
"""Read-only v0.3.0 environment gate; never starts or stops a build."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
SOURCE_SDK = Path(os.environ.get("REFERENCE_SDK", "/tmp/android-sdk-reference"))
PERSISTENT_SDK = Path("/mnt/agents/.tools/android-sdk")
JDK = Path("/mnt/agents/.tools/jdk-17")
EXPECTED_PLATFORM35_ENTRIES = 14000
EXPECTED_PLATFORM35_FILES = 11163
EXPECTED_PLATFORM35_DIRECTORIES = 2837
EXPECTED_PLATFORM35_SYMLINKS = 0
PINNED_PLATFORM35_HASHES = {
    "android.jar": "4566663c3876e022b4fa4ced8c8697c4ab1688267f090114fd92d027b32e619b",
    "core-for-system-modules.jar": "4279b723c69c851cea46a36d75ffd294649ec041176c0b786bafe62d1d1af1a6",
    "source.properties": "2c3764446f335ad2cc44383a0360fe247620b7c774ec100d5087771ac8ed3b28",
    "package.xml": "a690446f0cd89781d6d8a6c8021ba090e4226f0756ae7c59573b05c4f0520cc7",
}
errors: list[str] = []
retry_lock = threading.Lock()
io_retries = 0


def io_call(operation, attempts: int = 12):
    """Retry only transient EAGAIN; never hide persistent or content failures."""
    global io_retries
    for attempt in range(1, attempts + 1):
        try:
            return operation()
        except BlockingIOError:
            with retry_lock:
                io_retries += 1
            if attempt == attempts:
                raise
            time.sleep(min(0.05 * attempt, 0.5))
    raise AssertionError("unreachable")


def is_file(path: Path) -> bool:
    return io_call(lambda: path.is_file())


def sha256(path: Path) -> str:
    def hash_once() -> str:
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()
    return io_call(hash_once)


def tree(root: Path) -> dict[str, tuple[str, str]]:
    def build_tree() -> dict[str, tuple[str, str]]:
        entries: dict[str, tuple[str, str]] = {}
        if not root.is_dir():
            return entries

        def raise_error(error: OSError) -> None:
            raise error

        for directory, dirnames, filenames in os.walk(root, followlinks=False, onerror=raise_error):
            base = Path(directory)
            dirnames.sort()
            filenames.sort()
            for name in dirnames + filenames:
                path = base / name
                relative = path.relative_to(root).as_posix()
                if path.is_symlink():
                    entries[relative] = ("symlink", os.readlink(path))
                elif path.is_dir():
                    entries[relative] = ("directory", "")
                elif path.is_file():
                    entries[relative] = ("file", str(path.stat().st_size))
                else:
                    entries[relative] = ("other", "")
        return entries

    entries = io_call(build_tree)
    if not entries and not is_file(root):
        errors.append(f"missing or empty directory: {root}")
    return entries


def run_version(command: list[str]) -> None:
    result = io_call(lambda: subprocess.run(command, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT))
    print(f"$ {' '.join(command)}\nexit={result.returncode}\n{result.stdout.strip()}")
    if result.returncode != 0:
        errors.append(f"command failed: {' '.join(command)}")
    if "17." not in result.stdout:
        errors.append(f"JDK 17 version evidence missing: {' '.join(command)}")
    if command[0].endswith("/java") and "Temurin" not in result.stdout:
        errors.append("Temurin JDK evidence missing from java -version")


print(f"PROJECT_ROOT={ROOT}")
print(f"SOURCE_SDK={SOURCE_SDK}")
print(f"PERSISTENT_SDK={PERSISTENT_SDK}")
print(f"JDK={JDK}")

processes = io_call(lambda: subprocess.run(["ps", "-eo", "pid,args"], text=True, stdout=subprocess.PIPE, check=True)).stdout
active = [
    line for line in processes.splitlines()
    if "GradleDaemon" in line
    or "/gradle-8.9/bin/gradle" in line
    or "sdkmanager" in line
    or "repair_platform35" in line
    or "parallel_tree.py" in line
    or ("rsync" in line and "android-35" in line)
]
print(f"ACTIVE_GRADLE_PROCESSES={len(active)}")
for line in active:
    print(line)
if active:
    errors.append("active Gradle, SDK installation or Platform 35 repair process detected")

for executable in ("java", "javac", "jlink", "jmod"):
    path = JDK / "bin" / executable
    exists = is_file(path)
    executable_ok = io_call(lambda: os.access(path, os.X_OK))
    print(f"JDK_TOOL {executable}: exists={exists} executable={executable_ok}")
    if not exists or not executable_ok:
        errors.append(f"JDK tool unavailable: {path}")
for command in (
    [str(JDK / "bin" / "java"), "-version"],
    [str(JDK / "bin" / "javac"), "-version"],
    [str(JDK / "bin" / "jlink"), "--version"],
    [str(JDK / "bin" / "jmod"), "--version"],
):
    run_version(command)

source_root = SOURCE_SDK / "platforms" / "android-35"
target_root = PERSISTENT_SDK / "platforms" / "android-35"
source = tree(source_root)
target = tree(target_root)
print(f"PLATFORM35_SOURCE_ENTRIES={len(source)}")
print(f"PLATFORM35_TARGET_ENTRIES={len(target)}")
print(f"PLATFORM35_EXPECTED_ENTRIES={EXPECTED_PLATFORM35_ENTRIES}")
print(f"PLATFORM35_EXPECTED_FILES={EXPECTED_PLATFORM35_FILES}")
print(f"PLATFORM35_EXPECTED_DIRECTORIES={EXPECTED_PLATFORM35_DIRECTORIES}")
print(f"PLATFORM35_EXPECTED_SYMLINKS={EXPECTED_PLATFORM35_SYMLINKS}")
for label, entries in (("SOURCE", source), ("TARGET", target)):
    counts = {
        kind: sum(1 for metadata in entries.values() if metadata[0] == kind)
        for kind in ("file", "directory", "symlink", "other")
    }
    print(f"PLATFORM35_{label}_KIND_COUNTS={counts}")
    expected_counts = {
        "file": EXPECTED_PLATFORM35_FILES,
        "directory": EXPECTED_PLATFORM35_DIRECTORIES,
        "symlink": EXPECTED_PLATFORM35_SYMLINKS,
        "other": 0,
    }
    if len(entries) != EXPECTED_PLATFORM35_ENTRIES or counts != expected_counts:
        errors.append(f"Platform 35 {label} is not the complete known reference shape: {counts}")
only_source = sorted(source.keys() - target.keys())
only_target = sorted(target.keys() - source.keys())
metadata_mismatch = sorted(key for key in source.keys() & target.keys() if source[key] != target[key])
print(f"PLATFORM35_ONLY_SOURCE={len(only_source)}")
print(f"PLATFORM35_ONLY_TARGET={len(only_target)}")
print(f"PLATFORM35_METADATA_MISMATCH={len(metadata_mismatch)}")
for label, values in (("ONLY_SOURCE", only_source), ("ONLY_TARGET", only_target), ("METADATA_MISMATCH", metadata_mismatch)):
    for value in values[:20]:
        print(f"{label}: {value}")
structure_differs = bool(only_source or only_target or metadata_mismatch)
if structure_differs:
    errors.append("Platform 35 entry sets or metadata differ")

content_mismatch: list[str] = []
common_files = sorted(key for key in source.keys() & target.keys() if source[key][0] == target[key][0] == "file")
hashed = 0
if not structure_differs:
    def compare_file(relative: str) -> tuple[str, bool]:
        return relative, sha256(source_root / relative) == sha256(target_root / relative)

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(compare_file, relative) for relative in common_files]
        for future in as_completed(futures):
            relative, matches = future.result()
            hashed += 1
            if not matches:
                content_mismatch.append(relative)
            if hashed % 1000 == 0:
                print(f"PLATFORM35_HASH_PROGRESS={hashed}/{len(common_files)}", flush=True)
else:
    print("PLATFORM35_HASH_SKIPPED=STRUCTURE_DIFFERS")
print(f"PLATFORM35_FILES_HASHED={hashed}")
print(f"PLATFORM35_CONTENT_MISMATCH={len(content_mismatch)}")
for relative in sorted(content_mismatch)[:20]:
    print(f"CONTENT_MISMATCH: {relative}")
if content_mismatch:
    errors.append("Platform 35 file contents differ")

pinned_ok = True
for relative, expected_hash in PINNED_PLATFORM35_HASHES.items():
    for label, root in (("SOURCE", source_root), ("TARGET", target_root)):
        path = root / relative
        actual_hash = sha256(path) if is_file(path) else "MISSING"
        print(f"PINNED_HASH {label} {relative}: {actual_hash}")
        if actual_hash != expected_hash:
            pinned_ok = False
            errors.append(f"pinned official hash mismatch: {label} {relative}")
if pinned_ok:
    print("PINNED_CRITICAL_SDK_HASHES=PASS")

for relative in ("platforms/android-35/android.jar", "platforms/android-35/core-for-system-modules.jar"):
    path = PERSISTENT_SDK / relative
    exists = is_file(path)
    size = io_call(lambda: path.stat().st_size) if exists else -1
    print(f"SDK_REQUIRED {relative}: file={exists} size={size}")
    if not exists:
        errors.append(f"missing SDK file: {path}")
for major in ("34", "35"):
    directories = sorted(io_call(lambda: list((PERSISTENT_SDK / "build-tools").glob(f"{major}.*"))))
    directories = [path for path in directories if io_call(lambda: path.is_dir())]
    print(f"BUILD_TOOLS_{major}_DIRS={[path.name for path in directories]}")
    if not directories:
        errors.append(f"Build Tools {major} missing")
    for directory in directories:
        for tool in ("apksigner", "zipalign"):
            path = directory / tool
            exists = is_file(path)
            executable_ok = io_call(lambda: os.access(path, os.X_OK))
            print(f"BUILD_TOOL {path}: file={exists} executable={executable_ok}")
            if not exists or not executable_ok:
                errors.append(f"build tool unavailable: {path}")

local_properties = io_call(lambda: (ROOT / "local.properties").read_text())
expected = f"sdk.dir={PERSISTENT_SDK}"
print(f"LOCAL_PROPERTIES={local_properties.strip()}")
print(f"LOCAL_PROPERTIES_EXPECTED={expected}")
if local_properties.strip() != expected:
    errors.append("local.properties does not point exclusively to persistent SDK")

print(f"TRANSIENT_IO_RETRIES={io_retries}")
print(f"ERROR_COUNT={len(errors)}")
for error in errors:
    print(f"ERROR: {error}")
print("RESULT=PASS" if not errors else "RESULT=FAIL")
sys.exit(0 if not errors else 1)
