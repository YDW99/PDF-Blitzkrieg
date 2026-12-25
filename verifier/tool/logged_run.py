#!/usr/bin/env python3
"""Non-overwriting command runner with atomic exit-code receipts.

Protocol kept compatible with historical parsers:
  UTC start: ...
  COMMAND: ...
  <command stdout/stderr>
  UTC end: ...
  EXIT_CODE=<int>
An atomic .exit file holds RUNNING while executing and the integer exit code afterwards, so a
stale 0 from a previous run can never masquerade as a pass after a launch failure.
"""
from __future__ import annotations

import argparse
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fs_utils import atomic_write_text
from process_utils import kill_process_tree, utc_now_iso

RUN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")


def validate_run_id(run_id: str) -> str:
    if not RUN_ID_RE.match(run_id) or "/" in run_id or ".." in run_id:
        raise ValueError(f"Invalid run_id (no traversal allowed): {run_id!r}")
    return run_id


def run_logged(
    run_id: str,
    command: list[str],
    runs_dir: Path,
    timeout_s: float = 600.0,
    cwd: Path | None = None,
    allow_overwrite: bool = False,
) -> dict:
    validate_run_id(run_id)
    runs_dir.mkdir(parents=True, exist_ok=True)
    log_path = runs_dir / f"{run_id}.log"
    exit_path = runs_dir / f"{run_id}.exit"
    if (log_path.exists() or exit_path.exists()) and not allow_overwrite:
        raise FileExistsError(
            f"Refusing to overwrite existing run receipt {run_id} (.log/.exit). "
            "Pick a fresh unique run_id; history is append-only."
        )

    # Invalidate any prior exit receipt before even attempting to launch.
    atomic_write_text(exit_path, "RUNNING\n")
    start_iso = utc_now_iso()
    t0 = time.monotonic()
    code = 127
    timed_out = False
    chunks: list[str] = [f"UTC start: {start_iso}\nCOMMAND: {shlex.join(command)}\n"]

    atomic_write_text(log_path, "".join(chunks))
    try:
        proc = subprocess.Popen(
            command, cwd=str(cwd) if cwd else None, start_new_session=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        )
        try:
            out, _ = proc.communicate(timeout=timeout_s)
            chunks.append(out or "")
            code = proc.returncode if proc.returncode is not None else 1
        except subprocess.TimeoutExpired:
            timed_out = True
            chunks.append(f"\n[TIMEOUT after {timeout_s}s; killing process group]\n")
            try:
                os.killpg(proc.pid, 9)
            except OSError:
                pass
            try:
                out, _ = proc.communicate(timeout=15)
                chunks.append(out or "")
            except Exception:
                pass
            kill_process_tree(proc)
            code = 124
    except BaseException as error:
        chunks.append(f"\n[LAUNCH FAILURE] {type(error).__name__}: {error}\n")
        code = 127
    finally:
        end_iso = utc_now_iso()
        chunks.append(f"\nUTC end: {end_iso}\nEXIT_CODE={code}\n")
        atomic_write_text(log_path, "".join(chunks))
        atomic_write_text(exit_path, f"{code}\n")

    return {
        "runId": run_id, "command": command, "exitCode": code, "timedOut": timed_out,
        "durationMs": int((time.monotonic() - t0) * 1000),
        "log": str(log_path), "exitFile": str(exit_path),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--runs-dir", required=True, type=Path)
    parser.add_argument("--timeout", type=float, default=600.0)
    parser.add_argument("--cwd", type=Path, default=None)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    cmd = args.command[1:] if args.command and args.command[0] == "--" else args.command
    if not cmd:
        parser.error("command required after --")
    result = run_logged(args.run_id, cmd, args.runs_dir, args.timeout, args.cwd)
    print(f"{result['runId']} exit={result['exitCode']} log={result['log']}")
    return int(result["exitCode"])


if __name__ == "__main__":
    sys.exit(main())
