"""Supervise one isolated OpenCode attempt without exposing request logs."""

import contextlib
import os
import re
import signal
import subprocess
import time

UNAVAILABLE = re.compile(
    r"rate[ _-]?limit|too many requests|quota|insufficient|unauthori[sz]ed|"
    r"(?:HTTP|status(?:Code)?)\W*(?:401|402|403|404|429|502|503|504)\b|"
    r"trains? on (?:request|your) data|training policy|switch to an opencode go model|"
    r"model (?:is )?(?:unavailable|not found)|service unavailable|overloaded",
    re.IGNORECASE,
)


def stop_group(process):
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    with contextlib.suppress(subprocess.TimeoutExpired):
        process.wait(timeout=2)
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=5)


def run_attempt(args, env, out, err, idle_seconds=150, max_seconds=480):
    """Return success/unavailable/fatal; retry notices cannot hold a runner forever."""
    start = last_progress = time.monotonic()
    sizes = (0, 0)
    with out.open("wb") as stdout, err.open("wb") as stderr:
        process = subprocess.Popen(
            args, env=env, stdout=stdout, stderr=stderr, start_new_session=True
        )
        try:
            while True:
                try:
                    code = process.wait(timeout=0.2)
                except subprocess.TimeoutExpired:
                    code = None
                current = (out.stat().st_size, err.stat().st_size)
                now = time.monotonic()
                if current != sizes:
                    sizes, last_progress = current, now
                with err.open("rb") as stream:
                    stream.seek(max(0, current[1] - 16384))
                    notice = stream.read().decode(errors="replace")
                unavailable = bool(UNAVAILABLE.search(notice))
                if code is not None:
                    if code == 0 and current[0] > 0:
                        return "success"
                    return "unavailable" if unavailable and current[0] == 0 else "fatal"
                if unavailable:
                    return "unavailable" if current[0] == 0 else "fatal"
                if now - last_progress >= idle_seconds or now - start >= max_seconds:
                    return "unavailable" if current[0] == 0 else "fatal"
        finally:
            stop_group(process)
