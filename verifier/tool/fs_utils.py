"""Filesystem primitives: hashing, tree comparison, symlink guards, IO deadlines and atomic swap."""
from __future__ import annotations

import ctypes
import errno
import fcntl
import hashlib
import json
import multiprocessing
import os
import shutil
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str | None:
    if not path.is_file() or path.is_symlink():
        return None
    h = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def assert_not_symlink_root(root: Path, label: str = "root") -> Path:
    # Check symlink status BEFORE any resolve() call (resolve() hides the symlink).
    if root.is_symlink():
        raise ValueError(f"{label} must not be a symbolic link: {root}")
    if not root.exists():
        raise FileNotFoundError(f"{label} does not exist: {root}")
    return root


def atomic_write_text(path: Path, text: str, encoding: str = "utf-8") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding=encoding) as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def atomic_write_json(path: Path, obj) -> None:
    atomic_write_text(path, json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=False) + "\n")


def tree_entries(root: Path) -> dict[str, tuple]:
    """Map every file and directory to a typed entry so file 'x' and directory 'x' never collide."""
    assert_not_symlink_root(root, "tree root")
    resolved = root.resolve()
    entries: dict[str, tuple] = {}
    for current, dirs, files in os.walk(resolved, followlinks=False):
        cur_path = Path(current)
        for name in list(dirs):
            p = cur_path / name
            rel = p.relative_to(resolved).as_posix()
            if p.is_symlink():
                raise ValueError(f"Symlink inside tree is rejected: {p}")
            entries[rel] = ("dir", None)
        for name in files:
            p = cur_path / name
            rel = p.relative_to(resolved).as_posix()
            if p.is_symlink():
                raise ValueError(f"Symlink file inside tree is rejected: {p}")
            entries[rel] = ("file", sha256_file(p))
    return entries


def compare_trees(a: Path, b: Path) -> dict:
    ea, eb = tree_entries(a), tree_entries(b)
    only_a = sorted(set(ea) - set(eb))
    only_b = sorted(set(eb) - set(ea))
    type_mismatch = sorted(k for k in set(ea) & set(eb) if ea[k][0] != eb[k][0])
    content_mismatch = sorted(
        k for k in set(ea) & set(eb)
        if ea[k][0] == "file" and eb[k][0] == "file" and ea[k][1] != eb[k][1]
    )
    return {
        "equal": not (only_a or only_b or type_mismatch or content_mismatch),
        "onlyInA": only_a, "onlyInB": only_b,
        "typeMismatch": type_mismatch, "contentMismatch": content_mismatch,
        "filesCompared": sum(1 for v in ea.values() if v[0] == "file"),
    }


def _io_child(target, args, kwargs, out_path: str) -> None:
    try:
        result = target(*args, **kwargs)
        atomic_write_json(Path(out_path), {"ok": True, "result": result})
    except Exception as exc:  # child reports structured failure
        try:
            atomic_write_json(Path(out_path), {"ok": False, "error": f"{type(exc).__name__}: {exc}"})
        except Exception:
            pass


def io_with_deadline(fn, args=(), kwargs=None, timeout_s: float = 30.0, attempts: int = 3) -> object:
    """Run an IO operation in a child process with a hard wall-clock deadline.

    If a FUSE/system call stalls, the child is SIGKILLed and verified dead before returning or
    retrying. Callers must NOT reuse a staging path touched by a timed-out attempt.
    """
    kwargs = kwargs or {}
    last_error: Exception | None = None
    for attempt in range(1, attempts + 1):
        fd, out_file = tempfile.mkstemp(prefix="io-outcome-", suffix=".json")
        os.close(fd)
        os.unlink(out_file)
        ctx = multiprocessing.get_context("fork")
        proc = ctx.Process(target=_io_child, args=(fn, args, kwargs, out_file))
        proc.start()
        proc.join(timeout_s)
        if proc.is_alive():
            try:
                proc.kill()
            except OSError:
                pass
            proc.join(5.0)
            if proc.is_alive():
                last_error = TimeoutError(f"IO worker stuck after SIGKILL (attempt {attempt}/{attempts})")
                break
            last_error = TimeoutError(f"IO operation exceeded {timeout_s}s deadline (attempt {attempt}/{attempts})")
        else:
            if os.path.exists(out_file):
                data = json.loads(Path(out_file).read_text(encoding="utf-8"))
                try:
                    os.unlink(out_file)
                except OSError:
                    pass
                if data.get("ok"):
                    return data["result"]
                last_error = RuntimeError(str(data.get("error")))
            else:
                last_error = RuntimeError(f"IO worker exited with code {proc.exitcode} without result")
        if os.path.exists(out_file):
            try:
                os.unlink(out_file)
            except OSError:
                pass
        if isinstance(last_error, TimeoutError):
            # Never retry against potentially half-mutated staging in the same path blindly.
            time.sleep(0.2 * attempt)
        else:
            time.sleep(0.1 * attempt)
    raise last_error or RuntimeError("IO operation failed")


def atomic_replace_directory(staging: Path, target: Path) -> dict:
    """Atomically swap staging into target with unique backup and verified rollback fallback."""
    assert_not_symlink_root(staging, "staging")
    if target.exists() and target.is_symlink():
        raise ValueError(f"target must not be a symbolic link: {target}")
    resolved_target = target.resolve()
    resolved_staging = staging.resolve()
    if os.stat(resolved_staging).st_dev != os.stat(resolved_target.parent).st_dev:
        raise ValueError("staging and target must be on the same filesystem for atomic rename")

    libc = ctypes.CDLL(None, use_errno=True)
    renameat2 = getattr(libc, "renameat2", None)
    if renameat2 is not None and resolved_target.exists():
        renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        renameat2.restype = ctypes.c_int
        AT_FDCWD = -100
        RENAME_EXCHANGE = 2
        rc = renameat2(AT_FDCWD, os.fsencode(str(resolved_staging)), AT_FDCWD, os.fsencode(str(resolved_target)), RENAME_EXCHANGE)
        if rc == 0:
            return {"method": "renameat2-exchange", "oldTreePath": str(resolved_staging), "rolledBack": False}
        err = ctypes.get_errno()
        if err not in (errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP, errno.EXDEV):
            raise OSError(err, f"renameat2 exchange failed: {os.strerror(err)}")

    backup = resolved_target.parent / f".{resolved_target.name}.bak-{uuid.uuid4().hex[:12]}"
    if resolved_target.exists():
        os.rename(resolved_target, backup)
    try:
        os.rename(resolved_staging, resolved_target)
    except BaseException as install_error:
        rollback_ok = False
        rollback_error = None
        try:
            if backup.exists() and not resolved_target.exists():
                os.rename(backup, resolved_target)
            rollback_ok = resolved_target.exists()
        except BaseException as rb_exc:
            rollback_error = f"{type(rb_exc).__name__}: {rb_exc}"
        raise RuntimeError(
            f"Directory install failed ({install_error}); rollback_ok={rollback_ok}, "
            f"rollback_error={rollback_error}, backup={backup}"
        )
    return {"method": "rename-with-verified-backup", "oldTreePath": str(backup), "rolledBack": False}


@contextmanager
def exclusive_file_lock(lock_path: Path, timeout_s: float = 5.0):
    """OS advisory flock replacing brittle 'ps | grep' mutex checks. Process death auto-releases."""
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    start = time.monotonic()
    acquired = False
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except BlockingIOError:
                if time.monotonic() - start >= timeout_s:
                    raise TimeoutError(f"Another build holds lock {lock_path}")
                time.sleep(0.1)
        os.write(fd, str(os.getpid()).encode("ascii"))
        yield fd
    finally:
        if acquired:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
        os.close(fd)


def copy_tree_safe(src: Path, dst: Path) -> int:
    """Copy regular files with content hashes verified, rejecting symlinks in source."""
    assert_not_symlink_root(src, "copy source")
    if dst.is_symlink():
        raise ValueError(f"copy destination must not be a symlink: {dst}")
    copied = 0
    for current, dirs, files in os.walk(src, followlinks=False):
        cur = Path(current)
        rel_dir = cur.relative_to(src)
        (dst / rel_dir).mkdir(parents=True, exist_ok=True)
        for d in list(dirs):
            if (cur / d).is_symlink():
                raise ValueError(f"Symlink directory rejected in source: {cur / d}")
        for f in files:
            sp = cur / f
            if sp.is_symlink():
                raise ValueError(f"Symlink file rejected in source: {sp}")
            tp = dst / rel_dir / f
            shutil.copy2(sp, tp)
            if sha256_file(sp) != sha256_file(tp):
                raise IOError(f"Copy hash mismatch for {sp} -> {tp}")
            copied += 1
    return copied
