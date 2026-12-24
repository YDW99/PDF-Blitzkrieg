#!/usr/bin/env python3
"""Parallel content-only tree repair and exact comparison for slow FUSE mounts."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import os
from pathlib import Path
import sys
import threading
import time
import uuid

WORKERS = 16
retry_lock = threading.Lock()
io_retries = 0


def io_call(operation, attempts: int = 12):
    """Retry transient EAGAIN from the beginning; never hide content failures."""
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


def scan(root: Path) -> dict[str, tuple[str, str]]:
    def build_tree() -> dict[str, tuple[str, str]]:
        entries: dict[str, tuple[str, str]] = {}
        if not root.is_dir():
            raise RuntimeError(f"missing directory: {root}")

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

    return io_call(build_tree)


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


def remove_entry(root: Path, relative: str, kind: str) -> None:
    path = root / relative
    if kind == "directory":
        io_call(lambda: path.rmdir())
    else:
        io_call(lambda: path.unlink())


def copy_file(source_root: Path, target_root: Path, relative: str, expected_size: int) -> str:
    source = source_root / relative
    target = target_root / relative

    def copy_once() -> None:
        temporary = target.parent / f".blitzkrieg-{os.getpid()}-{uuid.uuid4().hex}.tmp"
        try:
            with source.open("rb") as source_stream, temporary.open("wb") as target_stream:
                while True:
                    chunk = source_stream.read(1024 * 1024)
                    if not chunk:
                        break
                    target_stream.write(chunk)
            os.replace(temporary, target)
            actual_size = target.stat().st_size
            if actual_size != expected_size:
                raise OSError(f"size changed during copy: {relative}: {actual_size} != {expected_size}")
        finally:
            if temporary.is_symlink() or temporary.is_file():
                temporary.unlink()

    io_call(copy_once)
    return relative


def copy_files(source_root: Path, target_root: Path, relatives: list[str], source: dict[str, tuple[str, str]]) -> None:
    completed = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [
            pool.submit(copy_file, source_root, target_root, relative, int(source[relative][1]))
            for relative in relatives
        ]
        for future in as_completed(futures):
            future.result()
            completed += 1
            if completed % 500 == 0 or (relatives and completed == len(relatives)):
                print(f"COPY_PROGRESS={completed}/{len(relatives)}", flush=True)


def content_mismatches(source_root: Path, target_root: Path, files: list[str]) -> list[str]:
    mismatches: list[str] = []
    completed = 0

    def compare_file(relative: str) -> tuple[str, bool]:
        return relative, sha256(source_root / relative) == sha256(target_root / relative)

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(compare_file, relative) for relative in files]
        for future in as_completed(futures):
            relative, matches = future.result()
            completed += 1
            if not matches:
                mismatches.append(relative)
            if completed % 1000 == 0 or completed == len(files):
                print(f"VERIFY_PROGRESS={completed}/{len(files)}", flush=True)
    return sorted(mismatches)


def synchronize(source_root: Path, target_root: Path) -> None:
    source = scan(source_root)
    target_root.mkdir(parents=True, exist_ok=True)
    target = scan(target_root)

    extras = sorted(target.keys() - source.keys(), key=lambda value: len(Path(value).parts), reverse=True)
    for relative in extras:
        remove_entry(target_root, relative, target[relative][0])
    print(f"COPY_REMOVED_EXTRA_ENTRIES={len(extras)}", flush=True)

    for relative in sorted(source.keys() & target.keys()):
        if source[relative][0] != target[relative][0]:
            remove_entry(target_root, relative, target[relative][0])
            del target[relative]

    directories = sorted(
        (relative for relative, metadata in source.items() if metadata[0] == "directory"),
        key=lambda value: len(Path(value).parts),
    )
    missing_directories = [relative for relative in directories if relative not in target]
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [
            pool.submit(lambda relative=relative: io_call(
                lambda: (target_root / relative).mkdir(parents=True, exist_ok=True)
            ))
            for relative in missing_directories
        ]
        for future in as_completed(futures):
            future.result()

    symlinks = sorted(relative for relative, metadata in source.items() if metadata[0] == "symlink")
    for relative in symlinks:
        path = target_root / relative
        if relative in target and target[relative] == source[relative]:
            continue
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            path.rmdir()
        os.symlink(source[relative][1], path)
    print(f"COPY_DIRECTORIES={len(directories)} COPY_MISSING_DIRECTORIES={len(missing_directories)} "
          f"COPY_SYMLINKS={len(symlinks)}", flush=True)

    files = sorted(relative for relative, metadata in source.items() if metadata[0] == "file")
    pending = [relative for relative in files if target.get(relative) != source[relative]]
    print(f"COPY_SOURCE_FILES={len(files)} COPY_MISSING_OR_SIZE_MISMATCH={len(pending)}", flush=True)
    copy_files(source_root, target_root, pending, source)

    for verify_round in range(1, 5):
        mismatches = content_mismatches(source_root, target_root, files)
        print(f"CONTENT_VERIFY_ROUND={verify_round} CONTENT_MISMATCH={len(mismatches)}", flush=True)
        if not mismatches:
            break
        if verify_round == 4:
            raise RuntimeError(f"content still differs after four verification rounds: {mismatches[:20]}")
        copy_files(source_root, target_root, mismatches, source)
    else:
        raise AssertionError("unreachable")

    copied = scan(target_root)
    if copied != source:
        only_source = sorted(source.keys() - copied.keys())
        only_target = sorted(copied.keys() - source.keys())
        metadata_mismatch = sorted(
            relative for relative in source.keys() & copied.keys() if source[relative] != copied[relative]
        )
        print(f"COPY_ONLY_SOURCE={len(only_source)} COPY_ONLY_TARGET={len(only_target)}")
        print(f"COPY_METADATA_MISMATCH={len(metadata_mismatch)}")
        raise RuntimeError("post-copy path/type/size/symlink metadata differs")
    print(f"COPY_CONTENT_VERIFIED_FILES={len(files)} COPY_WORKERS={WORKERS}", flush=True)
    print("COPY_STRUCTURE=PASS", flush=True)
    print("COPY_CONTENT=PASS", flush=True)
    print(f"TRANSIENT_IO_RETRIES={io_retries}", flush=True)


def compare(source_root: Path, target_root: Path) -> None:
    source = scan(source_root)
    target = scan(target_root)
    only_source = sorted(source.keys() - target.keys())
    only_target = sorted(target.keys() - source.keys())
    metadata_mismatch = sorted(
        relative for relative in source.keys() & target.keys() if source[relative] != target[relative]
    )
    print(f"SOURCE_ENTRIES={len(source)} TARGET_ENTRIES={len(target)}")
    print(f"ONLY_SOURCE={len(only_source)} ONLY_TARGET={len(only_target)}")
    print(f"METADATA_MISMATCH={len(metadata_mismatch)}")
    for label, values in (
        ("ONLY_SOURCE", only_source),
        ("ONLY_TARGET", only_target),
        ("METADATA_MISMATCH", metadata_mismatch),
    ):
        for relative in values[:50]:
            print(f"{label}: {relative}")

    files = sorted(
        relative for relative in source.keys() & target.keys()
        if source[relative][0] == target[relative][0] == "file"
    )
    content_mismatch: list[str] = []
    if not (only_source or only_target or metadata_mismatch):
        def compare_file(relative: str) -> tuple[str, bool]:
            return relative, sha256(source_root / relative) == sha256(target_root / relative)

        completed = 0
        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            futures = [pool.submit(compare_file, relative) for relative in files]
            for future in as_completed(futures):
                relative, matches = future.result()
                completed += 1
                if not matches:
                    content_mismatch.append(relative)
                if completed % 1000 == 0 or completed == len(files):
                    print(f"HASH_PROGRESS={completed}/{len(files)}", flush=True)
    else:
        print("HASH_SKIPPED=STRUCTURE_DIFFERS")
    print(f"FILES_HASHED={completed if not (only_source or only_target or metadata_mismatch) else 0}")
    print(f"CONTENT_MISMATCH={len(content_mismatch)}")
    for relative in sorted(content_mismatch)[:50]:
        print(f"CONTENT_MISMATCH: {relative}")
    print(f"COMPARE_WORKERS={WORKERS} TRANSIENT_IO_RETRIES={io_retries}")
    if only_source or only_target or metadata_mismatch or content_mismatch:
        print("TREE_COMPARISON=FAIL")
        raise SystemExit(1)
    print("TREE_COMPARISON=PASS")


def main() -> None:
    if len(sys.argv) != 4 or sys.argv[1] not in {"copy", "compare"}:
        raise SystemExit("usage: parallel_tree.py copy|compare SOURCE TARGET")
    mode, source_text, target_text = sys.argv[1:]
    source_root = Path(source_text).resolve()
    target_root = Path(target_text).resolve()
    if source_root == target_root or source_root in target_root.parents or target_root in source_root.parents:
        raise SystemExit("source and target must be disjoint trees")
    print(f"MODE={mode} SOURCE={source_root} TARGET={target_root}", flush=True)
    if mode == "copy":
        synchronize(source_root, target_root)
    else:
        compare(source_root, target_root)


if __name__ == "__main__":
    main()
