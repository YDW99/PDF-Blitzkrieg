#!/usr/bin/env python3
"""Run one command with durable timestamps, exact argv logging and exit-code capture."""
from __future__ import annotations

import datetime as dt
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
RUNS = ROOT / "verifier/runs"


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main() -> int:
    if len(sys.argv) < 4 or sys.argv[3] != "--":
        raise SystemExit("usage: logged_run.py RUN_ID TIMEOUT_SECONDS -- COMMAND [ARGS...]")
    run_id = sys.argv[1]
    if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z._-]*", run_id):
        raise SystemExit(f"unsafe run id: {run_id}")
    timeout = float(sys.argv[2])
    if timeout <= 0:
        raise SystemExit("timeout must be positive")
    command = sys.argv[4:]
    log_path = RUNS / f"{run_id}.log"
    exit_path = RUNS / f"{run_id}.exit"
    with log_path.open("w", encoding="utf-8") as log:
        log.write(f"UTC start: {utc_now()}\n")
        log.write(f"COMMAND: {shlex.join(command)}\n")
        log.flush()
        process = subprocess.Popen(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        code = 0
        try:
            return_code = process.wait(timeout=timeout)
            code = return_code if return_code >= 0 else 128 - return_code
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait(timeout=10)
            log.write("PROCESS_GROUP_TIMEOUT=YES\n")
            code = 124
        except Exception as exc:
            log.write(f"WRAPPER_ERROR={type(exc).__name__}: {exc}\n")
            code = 1
        log.write(f"UTC end: {utc_now()}\n")
        log.write(f"EXIT_CODE={code}\n")
        log.flush()
        exit_path.write_text(f"{code}\n", encoding="utf-8")
        return code


if __name__ == "__main__":
    raise SystemExit(main())
