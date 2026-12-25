"""Subprocess helpers with hard timeouts and process-group/descendant cleanup."""
from __future__ import annotations

import os
import signal
import subprocess
import time
from datetime import datetime, timezone


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _descendant_pids(root_pid: int) -> list[int]:
    children: dict[int, list[int]] = {}
    try:
        entries = os.listdir("/proc")
    except OSError:
        return []
    for entry in entries:
        if not entry.isdigit():
            continue
        pid = int(entry)
        try:
            with open(f"/proc/{pid}/stat", "r", encoding="ascii", errors="ignore") as handle:
                stat = handle.read()
            rparen = stat.rfind(")")
            if rparen < 0:
                continue
            ppid = int(stat[rparen + 2:].split()[1])
            children.setdefault(ppid, []).append(pid)
        except (OSError, ValueError, IndexError):
            continue
    result: list[int] = []
    stack = [root_pid]
    while stack:
        cur = stack.pop()
        for child in children.get(cur, []):
            result.append(child)
            stack.append(child)
    return result


def kill_process_tree(proc: subprocess.Popen, grace_s: float = 5.0) -> None:
    descendants = _descendant_pids(proc.pid)
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError, OSError):
        pass
    for pid in reversed(descendants):
        try:
            os.kill(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            pass
    try:
        proc.kill()
    except (ProcessLookupError, OSError):
        pass
    try:
        proc.wait(timeout=grace_s)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass


def run_command(
    argv: list[str],
    cwd: str | os.PathLike | None = None,
    env: dict | None = None,
    timeout_s: float = 600.0,
    capture_output: bool = True,
) -> dict:
    """Run argv without shell; kill full process group on timeout. Never leaves zombies running."""
    start = time.monotonic()
    timed_out = False
    exc: str | None = None
    proc = None
    stdout = ""
    stderr = ""
    try:
        proc = subprocess.Popen(
            argv, cwd=cwd, env=env, start_new_session=True,
            stdout=subprocess.PIPE if capture_output else None,
            stderr=subprocess.PIPE if capture_output else None,
            text=True, encoding="utf-8", errors="replace",
        )
        try:
            out, err = proc.communicate(timeout=timeout_s)
            stdout, stderr = out or "", err or ""
            code = proc.returncode if proc.returncode is not None else 1
        except subprocess.TimeoutExpired:
            timed_out = True
            # Drain pipes via communicate after killing to avoid deadlocks on full buffers.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                out, err = proc.communicate(timeout=15)
                stdout, stderr = out or "", err or ""
            except Exception:
                pass
            kill_process_tree(proc)
            code = 124
    except Exception as error:
        exc = f"{type(error).__name__}: {error}"
        code = 127
    finally:
        if proc is not None and proc.poll() is None:
            kill_process_tree(proc)
    return {
        "argv": list(argv),
        "exitCode": code,
        "timedOut": timed_out,
        "startException": exc,
        "durationMs": int((time.monotonic() - start) * 1000),
        "stdout": stdout,
        "stderr": stderr,
    }
