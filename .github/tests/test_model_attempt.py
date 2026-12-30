"""Exercise the actual process boundary, not just mocked fallback decisions."""

import importlib.util
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "model_attempt", ROOT / "scripts/model_attempt.py"
)
attempt = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(attempt)

ERROR = "\x1b[91m\x1b[1mError: \x1b[0m"
RETRY = "\x1b[93m\x1b[1m! \x1b[0mretrying "


class ProcessTests(unittest.TestCase):
    def run_script(self, source, idle=0.35):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            started = time.monotonic()
            outcome = attempt.run_attempt(
                [sys.executable, "-c", source],
                dict(os.environ),
                root / "out",
                root / "err",
                idle_seconds=idle,
                max_seconds=2,
            )
            return outcome, time.monotonic() - started

    def run_script_with_meta(self, source, idle=0.35, maximum=2):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            meta = {}
            outcome = attempt.run_attempt(
                [sys.executable, "-c", source],
                dict(os.environ),
                root / "out",
                root / "err",
                idle_seconds=idle,
                max_seconds=maximum,
                meta=meta,
            )
            return outcome, meta

    def test_deadline_after_stderr_progress_is_partial(self):
        source = "import sys,time;print('reading diff',file=sys.stderr,flush=True);time.sleep(60)"
        for idle, maximum, reason in (
            (0.35, 2, "idle-timeout"),
            (2, 0.35, "max-timeout"),
        ):
            with self.subTest(reason=reason):
                outcome, meta = self.run_script_with_meta(source, idle, maximum)
                self.assertEqual(outcome, "partial")
                self.assertEqual(meta["reason"], f"partial-output:{reason}")
                self.assertEqual(meta["stdout_bytes"], 0)
                self.assertGreater(meta["stderr_bytes"], 0)

    def test_successful_response(self):
        self.assertEqual(self.run_script("print('report')")[0], "success")

    def test_actual_rate_limit_retry_cannot_hold_the_runner(self):
        source = (
            "import sys,time; "
            "print("
            + repr(RETRY + "(attempt 2): Rate limit exceeded. Please try again later.")
            + ", file=sys.stderr, flush=True); "
            "time.sleep(60)"
        )
        outcome, seconds = self.run_script(source)
        self.assertEqual(outcome, "unavailable")
        self.assertLess(seconds, 3)

    def test_free_usage_limit_error_is_provider_unavailable(self):
        source = (
            "import sys; print("
            + repr(
                ERROR
                + "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models."
            )
            + ", file=sys.stderr)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "unavailable")
        self.assertEqual(meta["reason"], "usage_limit")
        self.assertEqual(meta["exit_code"], 0)

    def test_unrecognized_error_does_not_mask_later_provider_error(self):
        source = (
            "import sys; print("
            + repr(ERROR + "Unexpected tool failure.")
            + ", file=sys.stderr); print("
            + repr(ERROR + "Free usage limit reached. Connect a provider.")
            + ", file=sys.stderr, flush=True); raise SystemExit(1)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "unavailable")
        self.assertEqual(meta["reason"], "usage_limit")

    def test_console_reconnect_error_is_provider_unavailable(self):
        source = (
            "import sys; print("
            + repr(ERROR + "Reconnect OpenCode Console to continue.")
            + ", file=sys.stderr); raise SystemExit(1)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "unavailable")
        self.assertEqual(meta["reason"], "auth")

    def test_raw_stderr_tool_output_is_not_a_provider_failure(self):
        source = (
            "import sys; print('> build · model', file=sys.stderr); "
            "print('$ cat note.txt', file=sys.stderr); "
            "print('usage limit quota overloaded rate limit', file=sys.stderr); "
            "print('Rate limit exceeded', flush=True)"
        )
        outcome, _ = self.run_script_with_meta(source)
        self.assertEqual(outcome, "success")

    def test_plain_error_text_is_not_a_provider_failure(self):
        source = (
            "import sys; print('Error: Free usage limit reached. quota', file=sys.stderr); "
            "raise SystemExit(1)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "fatal")
        self.assertEqual(meta["reason"], "unclassified-failure")

    def test_stdout_is_not_used_to_classify_a_provider_failure(self):
        self.assertEqual(
            self.run_script("print('review text about rate limit')")[0], "success"
        )

    def test_partial_work_is_not_a_completed_review(self):
        source = (
            "import sys,time; print('started review',flush=True); "
            "print("
            + repr(RETRY + "(attempt 2): Rate limit exceeded")
            + ", file=sys.stderr, flush=True); "
            "time.sleep(60)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "partial")
        self.assertEqual(meta["reason"], "partial-output:rate_limit")
        self.assertGreater(meta["stdout_bytes"], 0)

    def test_vibehost_414_deadline_discards_progress_and_returns_partial(self):
        source = "import time; print('private progress', flush=True); time.sleep(60)"
        for idle, maximum, reason in [
            (0.4, 3, "idle-timeout"),
            (3, 0.4, "max-timeout"),
        ]:
            with self.subTest(reason=reason):
                outcome, meta = self.run_script_with_meta(source, idle, maximum)
                self.assertEqual(outcome, "partial")
                self.assertEqual(meta["reason"], "partial-output:" + reason)
                self.assertIsNone(meta["exit_code"])
                self.assertNotIn("private progress", repr(meta))

    def test_unknown_nonzero_exit_with_progress_is_still_fatal(self):
        outcome, meta = self.run_script_with_meta(
            "print('progress'); raise SystemExit(7)"
        )
        self.assertEqual((outcome, meta["exit_code"]), ("fatal", 7))

    def test_ostia_127_country_notice_is_model_unavailability(self):
        message = "This model is not available in your country"
        for notice, expected in [
            (ERROR + message, ("unavailable", "region")),
            (ERROR + message + " \t", ("unavailable", "region")),
            (ERROR + message.upper() + ".", ("unavailable", "region")),
            (message, ("fatal", "unclassified-failure")),
            (ERROR + "Tool failed: " + message, ("fatal", "unclassified-failure")),
            (ERROR + message + " configuration", ("fatal", "unclassified-failure")),
        ]:
            with self.subTest(notice=notice):
                source = f"import sys; print({notice!r}, file=sys.stderr); sys.exit(1)"
                outcome, meta = self.run_script_with_meta(source)
                self.assertEqual((outcome, meta["reason"]), expected)
                self.assertNotIn(message, repr(meta))

    def test_unknown_failure_is_fatal(self):
        self.assertEqual(
            self.run_script("raise ValueError('bad configuration')")[0], "fatal"
        )

    def test_pr_410_variant_failure_is_identified_without_authorizing_fallback(self):
        # Exact 73-byte stderr from the isolated OpenCode 2.7.0 replay.
        notice = ERROR + "Variant unavailable for opencode/hy4-flash-free: max\n"
        self.assertEqual(len(notice.encode()), 73)
        source = (
            "import sys; sys.stderr.write(" + repr(notice) + "); raise SystemExit(1)"
        )
        outcome, meta = self.run_script_with_meta(source)
        self.assertEqual(outcome, "fatal")
        self.assertEqual(meta["reason"], "variant-unavailable")
        self.assertNotIn("hy4-flash-free", repr(meta))

    def test_failure_metadata_is_bounded_and_has_no_content(self):
        outcome, meta = self.run_script_with_meta(
            "raise ValueError('private provider detail')"
        )
        self.assertEqual(outcome, "fatal")
        self.assertEqual(
            set(meta),
            {
                "outcome",
                "reason",
                "exit_code",
                "signal",
                "stdout_bytes",
                "stderr_bytes",
                "seconds",
            },
        )
        self.assertEqual(meta["reason"], "unclassified-failure")
        self.assertEqual(meta["exit_code"], 1)
        self.assertNotIn("private provider detail", repr(meta))

    def test_empty_success_is_not_a_review(self):
        self.assertEqual(self.run_script("pass")[0], "fatal")

    def test_no_progress_is_bounded(self):
        outcome, seconds = self.run_script("import time; time.sleep(60)")
        self.assertEqual(outcome, "unavailable")
        self.assertLess(seconds, 3)

    def test_process_group_is_stopped_including_the_private_server(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            pidfile = root / "child.pid"
            source = (
                "import subprocess,sys,time,pathlib; "
                "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); "
                f"pathlib.Path({str(pidfile)!r}).write_text(str(child.pid)); "
                "print("
                + repr(RETRY + "(attempt 2): Rate limit exceeded")
                + ", file=sys.stderr, flush=True); "
                "time.sleep(60)"
            )
            result = attempt.run_attempt(
                [sys.executable, "-c", source],
                dict(os.environ),
                root / "out",
                root / "err",
            )
            self.assertEqual(result, "unavailable")
            pid = int(pidfile.read_text())
            # A reaped process disappears; a zombie is already stopped as well.
            import subprocess

            status = subprocess.run(
                ["ps", "-p", str(pid), "-o", "stat="],
                check=False,
                capture_output=True,
                text=True,
            ).stdout.strip()
            self.assertTrue(not status or status.startswith("Z"), status)
