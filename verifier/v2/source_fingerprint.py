#!/usr/bin/env python3
"""Deterministic content fingerprint for an explicit set of source inputs."""
from __future__ import annotations

import hashlib
from pathlib import Path
import sys


def tree_fingerprint(base: Path, roots: list[Path]) -> str:
    base = base.resolve()
    files: dict[str, Path] = {}
    for root in roots:
        root = root.resolve()
        candidates = [root] if root.is_file() else list(root.rglob("*")) if root.is_dir() else []
        if not candidates:
            raise RuntimeError(f"missing or empty fingerprint input: {root}")
        for path in candidates:
            if path.is_symlink():
                raise RuntimeError(f"symlink is not allowed in fingerprint inputs: {path}")
            if path.is_file():
                relative = path.relative_to(base).as_posix()
                files[relative] = path
    if not files:
        raise RuntimeError("fingerprint has no files")
    digest = hashlib.sha256()
    for relative in sorted(files):
        path = files[relative]
        file_hash = hashlib.sha256(path.read_bytes()).hexdigest()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(file_hash.encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


if __name__ == "__main__":
    if len(sys.argv) < 4:
        raise SystemExit("usage: source_fingerprint.py BASE ROOT [ROOT ...]")
    print(tree_fingerprint(Path(sys.argv[1]), [Path(value) for value in sys.argv[2:]]))
