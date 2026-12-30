"""Supervise one isolated OpenCode attempt without exposing request logs."""

import contextlib
import os
import re
import signal
import subprocess
import time

UNAVAILABLE = re.compile(
    r"(?P<usage_limit>free usage|usage limit|quota|insufficient|payment required|"
    r"no credits|out of credits|connect a provider|subscribe to opencode go|"
    r"switch models|switch to an opencode go model)|"
    r"(?P<rate_limit>rate[ _-]?limit|too many requests)|"
    r"(?P<auth>unauthori[sz]ed|reconnect opencode console)|"
    r"(?P<http>(?:HTTP|status(?:Code)?)\W*(?:401|402|403|404|429|502|503|504)\b)|"
    r"(?P<training>trains? on (?:request|your) data|training policy)|"
    r"(?P<model>model (?:is )?(?:unavailable|not found)|service unavailable|overloaded)",
    re.IGNORECASE,
)

# OpenCode prints its own status lines with these exact ANSI prefixes. Tool
# commands and their raw output also go to stderr, so scanning raw stderr would
# classify PR text or file contents as provider failures.
ERROR_PREFIX = "\x1b[91m\x1b[1mError: \x1b[0m"
RETRY_PREFIX = "\x1b[93m\x1b[1m! \x1b[0mretrying "


def classify_message(message):
    match = UNAVAILABLE.search(message)
    if not match:
        return None
    return next(name for name, value in match.groupdict().items() if value)


def unavailable_reason(notice):
    for line in notice.splitlines():
        if line.startswith(ERROR_PREFIX):
            message = line[len(ERROR_PREFIX) :]
            if re.fullmatch(
                r"this model is not available in your country[.!]?",
                message.strip(),
                re.IGNORECASE,
            ):
                return "region"
            reason = classify_message(message)
            if reason:
                return reason
        elif line.startswith(RETRY_PREFIX):
            return classify_message(line[len(RETRY_PREFIX) :]) or "retry"
    return None


def fatal_reason(notice):
    for line in notice.splitlines():
        if line.startswith(ERROR_PREFIX) and re.fullmatch(
            r"Variant unavailable for [A-Za-z0-9._/-]+: [A-Za-z0-9_-]+",
            line[len(ERROR_PREFIX) :].strip(),
        ):
            return "variant-unavailable"
    return "unclassified-failure"


def stop_group(process):
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    with contextlib.suppress(subprocess.TimeoutExpired):
        process.wait(timeout=2)
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=5)


def run_attempt(args, env, out, err, idle_seconds=150, max_seconds=900, meta=None):
    """Return success/unavailable/partial/fatal; retry notices cannot hold a runner forever."""
    start = last_progress = time.monotonic()
    sizes = (0, 0)

    def finish(outcome, reason, code=None):
        if meta is not None:
            meta.clear()
            meta.update(
                outcome=outcome,
                reason=reason,
                exit_code=code,
                signal=-code if code is not None and code < 0 else None,
                stdout_bytes=sizes[0],
                stderr_bytes=sizes[1],
                seconds=round(time.monotonic() - start, 3),
            )
        return outcome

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
                reason = unavailable_reason(notice)
                if code is not None:
                    if code == 0 and current[0] > 0:
                        return finish("success", "completed", code)
                    if reason and current[0] == 0:
                        return finish("unavailable", reason, code)
                    if reason and current[0] > 0:
                        return finish("partial", f"partial-output:{reason}", code)
                    if current[0] > 0:
                        return finish("fatal", "partial-output", code)
                    if code == 0:
                        return finish("fatal", "empty-output", code)
                    return finish("fatal", fatal_reason(notice), code)
                if reason:
                    if current[0] == 0:
                        return finish("unavailable", reason, None)
                    return finish("partial", f"partial-output:{reason}", None)
                idle = now - last_progress >= idle_seconds
                if idle or now - start >= max_seconds:
                    reason = "idle-timeout" if idle else "max-timeout"
                    # Progress text is never a report. A supervisor deadline is
                    # distinguishable from a child exiting with an unknown error.
                    if current[0] > 0:
                        return finish("partial", f"partial-output:{reason}")
                    return finish("unavailable", reason)
        finally:
            stop_group(process)
