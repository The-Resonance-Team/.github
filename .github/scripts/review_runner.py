"""Try every ordinary free model before resolving the cheapest included Go model."""

import os
import re
import shutil
import subprocess
from pathlib import Path

from model_attempt import run_attempt


def valid_ref(ref, provider):
    return isinstance(ref, str) and bool(
        re.fullmatch(provider + r"/[A-Za-z0-9._/-]+(?:#[A-Za-z0-9_-]+)?", ref)
    )


def route(candidates, keys, attempt, go_pick):
    if not keys:
        raise RuntimeError("No available API key")
    invalid_report = False
    for ref in candidates:
        if not valid_ref(ref, "opencode"):
            raise RuntimeError("Invalid primary model plan")
        for key in keys:
            outcome = attempt(ref, key)
            if outcome == "success":
                return ref, key
            if outcome == "invalid-report":
                invalid_report = True
                continue
            if outcome not in ("unavailable", "partial"):
                raise RuntimeError(
                    "fatal ordinary-model failure; Go fallback not authorized"
                )
    if invalid_report:
        raise RuntimeError("Malformed output does not authorize Go fallback")
    # Go metadata/entitlement is deliberately not read until this point.
    for key in keys:
        try:
            ref = go_pick(key)
        except (RuntimeError, subprocess.SubprocessError):
            continue
        if not valid_ref(ref, "opencode-go"):
            continue
        outcome = attempt(ref, key)
        if outcome == "success":
            return ref, key
        if outcome == "partial":
            raise RuntimeError(
                "partial Go model output; not retrying another paid attempt"
            )
        if outcome != "unavailable":
            raise RuntimeError("fatal Go model failure")
    raise RuntimeError("No available ordinary free model or eligible Go fallback")


def checkout_head():
    return subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
        timeout=10,
    ).stdout.strip()


def main():
    scripts = Path(__file__).resolve().parent
    temp = Path(os.environ["RUNNER_TEMP"])
    keys = list(
        dict.fromkeys(
            line.strip()
            for line in (temp / "api-keys.txt").read_text().splitlines()
            if line.strip()
        )
    )
    candidates = list(
        dict.fromkeys(
            line
            for line in os.getenv("CANDIDATES", "").replace("%0A", "\n").splitlines()
            if line
        )
    )
    fallback = os.getenv("FALLBACK", "none")
    if fallback not in ("none", "go-cheapest"):
        raise RuntimeError("Invalid fallback policy")
    counter = 0
    report = temp / "report.md"
    home = os.environ["HOME_ISOLATED"]

    patch = os.getenv("MODE") == "patch"
    base = checkout_head() if patch else None
    count = "0"

    def attempt(ref, key):
        nonlocal counter, count
        counter += 1
        out = temp / f"report-{counter}.md"
        err = temp / f"opencode-{counter}.log"
        env = dict(os.environ, HOME=home, OPENCODE_API_KEY=key)
        for name in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"):
            env.pop(name, None)
        print(f"attempt {counter}: {ref} (API key {keys.index(key) + 1})", flush=True)
        # A private server lets this attempt's process group be stopped safely.
        args = [
            "opencode",
            "--standalone",
            "run",
            "--auto",
            "--archived",
            "--title",
            f"OpenCode review PR #{os.environ['PR']}",
            "--model",
            ref,
            Path(os.environ["PROMPT_PATH"]).read_text(),
        ]
        meta = {}
        outcome = run_attempt(args, env, out, err, meta=meta)
        if outcome == "success" and not patch:
            # Validate this attempt before promoting its output to report.md.
            result = subprocess.run(
                ["bun", str(scripts / "post-review.ts"), "--count-only", str(out)],
                check=False,
                capture_output=True,
                text=True,
                timeout=30,
            )
            if result.returncode == 65:
                outcome = "invalid-report"
                meta["reason"] = "incomplete-report"
            else:
                result.check_returncode()
                count = result.stdout.strip()
                if not count.isdecimal():
                    raise RuntimeError("Invalid review report count")
        if patch:
            dirty = False
            if outcome != "success":
                status = subprocess.run(
                    ["git", "status", "--porcelain"],
                    capture_output=True,
                    text=True,
                    check=True,
                    timeout=10,
                )
                dirty = bool(status.stdout.strip())
            # Reject partial retries and successful patches that committed changes.
            if dirty or checkout_head() != base:
                outcome = "fatal"
                meta["outcome"] = outcome
                meta["reason"] = "working-tree-modified"
        if outcome == "success":
            shutil.copyfile(out, report)
        else:
            print(
                f"attempt {counter}: {outcome}; reason={meta.get('reason')} "
                f"exit={meta.get('exit_code')} signal={meta.get('signal')} "
                f"stdout={meta.get('stdout_bytes')}B stderr={meta.get('stderr_bytes')}B "
                f"elapsed={meta.get('seconds')}s; no request content logged",
                flush=True,
            )
        return outcome

    def go_pick(key):
        if fallback != "go-cheapest":
            raise RuntimeError("Go fallback disabled")
        env = dict(
            os.environ,
            OPENCODE_API_KEY=key,
            OPENCODE_MODEL=os.getenv("MODEL_OVERRIDE", ""),
            OPENCODE_VARIANT=os.getenv("VARIANT_OVERRIDE", ""),
        )
        result = subprocess.run(
            ["bun", str(scripts / "go-fallback.ts")],
            env=env,
            check=False,
            capture_output=True,
            text=True,
            timeout=45,
        )
        if result.returncode:
            print("Go fallback unavailable for this key", flush=True)
            raise RuntimeError("No eligible Go access")
        return result.stdout.strip()

    ref, _ = route(candidates, keys, attempt, go_pick)
    model, _, variant = ref.partition("#")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as stream:
        if patch:
            stream.write(f"base-sha={base}\n")
        stream.write(
            f"report={report}\nfindings={count}\nmodel={model}\nvariant={variant}\n"
        )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError):
        print(
            "::error::AI review failed; no usable free model and Go fallback, or a fatal runtime/configuration error",
            flush=True,
        )
        raise SystemExit(1) from None
