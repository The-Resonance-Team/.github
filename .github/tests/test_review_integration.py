"""Test the workflow runner entry point with explicit CLI fixtures; no model calls."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/review_runner.py"
FIXTURE = """#!/usr/bin/env python3
import json,os,pathlib,subprocess,sys,time
name=pathlib.Path(sys.argv[0]).name
trace=pathlib.Path(os.environ['TRACE'])
if name=='opencode':
 ref=sys.argv[sys.argv.index('--model')+1]
 with trace.open('a') as out:out.write(json.dumps(['attempt',ref])+'\\n')
 case=os.environ['CASE']
 if case=='committed-success':
  pathlib.Path('partial-edit.txt').write_text('edited')
  subprocess.run(['git','add','partial-edit.txt'],check=True)
  subprocess.run(['git','commit','-qm','unexpected commit'],check=True)
  print('review report',flush=True)
 elif case=='free-success' or (case in ('timeout-next-free','clean-timeout','dirty-timeout','committed-timeout','malformed-next-free','next-free','next-free-limit','partial-next-free','region') and ref=='opencode/big-pickle') or ref.startswith('opencode-go/'):
  print('review report',flush=True)
 elif case.startswith('malformed'):
  print('private partial output',flush=True)
 elif case in ('timeout-next-free','clean-timeout','dirty-timeout','committed-timeout'):
  if case=='dirty-timeout':pathlib.Path('partial-edit.txt').write_text('edited')
  if case=='committed-timeout':
   pathlib.Path('partial-edit.txt').write_text('edited')
   subprocess.run(['git','add','partial-edit.txt'],check=True)
   subprocess.run(['git','commit','-qm','unexpected commit'],check=True)
  print('private partial output',flush=True)
  time.sleep(60)
 elif case=='region' and ref=='opencode/first':
  print('\\x1b[91m\\x1b[1mError: \\x1b[0mThis model is not available in your country',file=sys.stderr)
  sys.exit(1)
 elif case in ('partial-next-free','partial-no-go') and ref=='opencode/first':
  print('partial review text',flush=True)
  print('\\x1b[93m\\x1b[1m! \\x1b[0mretrying (attempt 2): Rate limit exceeded',file=sys.stderr,flush=True)
  time.sleep(60)
 elif case in ('free-limit','next-free-limit'):
  print('\\x1b[91m\\x1b[1mError: \\x1b[0mFree usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.',file=sys.stderr,flush=True)
 else:
  print('\\x1b[93m\\x1b[1m! \\x1b[0mretrying (attempt 2): Rate limit exceeded',file=sys.stderr,flush=True)
  time.sleep(60)
elif sys.argv[1].endswith('go-fallback.ts'):
 with trace.open('a') as out:out.write(json.dumps(['go-pick'])+'\\n')
 if os.environ['CASE']=='no-go':sys.exit(1)
 print('opencode-go/hy4-flash#high')
elif pathlib.Path(sys.argv[-1]).read_text().strip()=='private partial output':sys.exit(65)
else:print('0')
"""


class WorkflowTests(unittest.TestCase):
    def run_case(self, case):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ("bun", "opencode"):
                target = root / name
                target.write_text(
                    FIXTURE.replace("#!/usr/bin/env python3", "#!" + sys.executable)
                )
                target.chmod(0o700)
            (root / "api-keys.txt").write_text("private-fixture-key\n")
            (root / "prompt").write_text("fixture prompt")
            (root / "output").touch()
            env = dict(
                os.environ,
                PATH=str(root) + os.pathsep + os.environ["PATH"],
                RUNNER_TEMP=str(root),
                HOME_ISOLATED=str(root / "home"),
                PR="1",
                PROMPT_PATH=str(root / "prompt"),
                GITHUB_OUTPUT=str(root / "output"),
                CANDIDATES="opencode/first%0Aopencode/big-pickle",
                FALLBACK="go-cheapest",
                TRACE=str(root / "trace"),
                CASE=case,
            )
            command = [sys.executable, "-B", str(SCRIPT)]
            checkout = root / "checkout"
            checkout.mkdir()
            if case in (
                "timeout-next-free",
                "clean-timeout",
                "dirty-timeout",
                "committed-timeout",
                "committed-success",
            ):
                # Real supervisor and child, with a short deadline for the test.
                env["MODE"] = "review" if case == "timeout-next-free" else "patch"
                env["FALLBACK"] = "none"
                if env["MODE"] == "patch":
                    for args in (
                        ["init", "-q"],
                        ["config", "user.name", "Test"],
                        ["config", "user.email", "test@example.com"],
                        ["commit", "-qm", "base", "--allow-empty"],
                    ):
                        subprocess.run(["git", *args], cwd=checkout, check=True)
                command = [
                    sys.executable,
                    "-B",
                    "-c",
                    (
                        f"import sys, functools;sys.path.insert(0, {str(SCRIPT.parent)!r});"
                        "import review_runner as r;"
                        "r.run_attempt=functools.partial(r.run_attempt,max_seconds=0.5);"
                        "sys.exit(r.main())"
                    ),
                ]
            process = subprocess.run(
                command,
                cwd=checkout,
                check=False,
                env=env,
                capture_output=True,
                text=True,
                timeout=8,
            )
            trace = [
                json.loads(line) for line in (root / "trace").read_text().splitlines()
            ]
            logs = process.stdout + process.stderr
            self.assertNotIn("private-fixture-key", logs)
            self.assertNotIn("fixture prompt", logs)
            self.assertNotIn("private partial output", logs)
            if (
                case in ("timeout-next-free", "clean-timeout", "malformed-next-free")
                and process.returncode == 0
            ):
                self.assertEqual((root / "report.md").read_text(), "review report\n")
            if case in (
                "dirty-timeout",
                "committed-timeout",
                "committed-success",
                "malformed-all",
            ):
                self.assertFalse((root / "report.md").exists())
            return process.returncode, trace, (root / "output").read_text(), logs

    def test_workflow_uses_free_without_reading_go_metadata(self):
        code, trace, output, _ = self.run_case("free-success")
        self.assertEqual(code, 0)
        self.assertEqual(trace, [["attempt", "opencode/first"]])
        self.assertIn("model=opencode/first", output)

    def test_retrying_first_free_does_not_skip_the_second_free(self):
        code, trace, output, logs = self.run_case("next-free")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)
        self.assertIn("reason=rate_limit", logs)
        self.assertIn("no request content logged", logs)

    def test_free_usage_limit_continues_to_the_next_free_route(self):
        code, trace, output, logs = self.run_case("next-free-limit")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)
        self.assertIn("reason=usage_limit", logs)
        self.assertIn("exit=0", logs)
        self.assertIn("no request content logged", logs)

    def test_ostia_127_region_denial_tries_next_free_before_go(self):
        code, trace, output, logs = self.run_case("region")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)
        self.assertIn("reason=region", logs)
        self.assertNotIn("your country", logs)

    def test_partial_free_output_continues_to_later_free_route(self):
        code, trace, output, logs = self.run_case("partial-next-free")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)
        self.assertIn("partial; reason=partial-output:rate_limit", logs)
        self.assertIn("no request content logged", logs)

    def test_partial_free_output_falls_through_to_go_after_all_free(self):
        code, trace, output, logs = self.run_case("partial-no-go")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace,
            [
                ["attempt", "opencode/first"],
                ["attempt", "opencode/big-pickle"],
                ["go-pick"],
                ["attempt", "opencode-go/hy4-flash#high"],
            ],
        )
        self.assertIn("model=opencode-go/hy4-flash\nvariant=high", output)
        self.assertIn("partial; reason=partial-output", logs)

    def test_workflow_go_is_late_and_keeps_the_selected_variant(self):
        code, trace, output, _ = self.run_case("all-free-unavailable")
        self.assertEqual(code, 0)
        self.assertEqual(
            trace,
            [
                ["attempt", "opencode/first"],
                ["attempt", "opencode/big-pickle"],
                ["go-pick"],
                ["attempt", "opencode-go/hy4-flash#high"],
            ],
        )
        self.assertIn("model=opencode-go/hy4-flash\nvariant=high", output)

    def test_missing_go_after_free_exhaustion_fails_the_workflow(self):
        code, trace, output, _ = self.run_case("no-go")
        self.assertEqual(code, 1)
        self.assertEqual(trace[-1], ["go-pick"])
        self.assertEqual(output, "")

    def test_timeout_after_progress_tries_the_next_free_model(self):
        code, trace, output, logs = self.run_case("timeout-next-free")
        self.assertEqual(code, 0, logs)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)
        self.assertIn("partial-output:max-timeout", logs)

    def test_timed_out_patch_with_edits_never_retries(self):
        code, trace, output, logs = self.run_case("dirty-timeout")
        self.assertNotEqual(code, 0)
        self.assertEqual(trace, [["attempt", "opencode/first"]])
        self.assertIn("working-tree-modified", logs)
        self.assertEqual(output, "")

    def test_timed_out_patch_with_a_clean_but_moved_head_never_retries(self):
        code, trace, output, logs = self.run_case("committed-timeout")
        self.assertNotEqual(code, 0)
        self.assertEqual(trace, [["attempt", "opencode/first"]])
        self.assertIn("working-tree-modified", logs)
        self.assertEqual(output, "")

    def test_successful_patch_that_commits_changes_is_rejected(self):
        code, trace, output, logs = self.run_case("committed-success")
        self.assertNotEqual(code, 0)
        self.assertEqual(trace, [["attempt", "opencode/first"]])
        self.assertIn("working-tree-modified", logs)
        self.assertEqual(output, "")

    def test_timed_out_clean_patch_can_retry_the_next_free_model(self):
        code, trace, output, logs = self.run_case("clean-timeout")
        self.assertEqual(code, 0, logs)
        self.assertRegex(output, r"base-sha=[0-9a-f]{40}\n")
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)

    def test_invalid_success_is_discarded_before_trying_another_free_route(self):
        code, trace, output, logs = self.run_case("malformed-next-free")
        self.assertEqual(code, 0, logs)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertIn("model=opencode/big-pickle", output)

    def test_malformed_success_never_authorizes_go_or_publishes_a_report(self):
        code, trace, output, _ = self.run_case("malformed-all")
        self.assertNotEqual(code, 0)
        self.assertEqual(
            trace, [["attempt", "opencode/first"], ["attempt", "opencode/big-pickle"]]
        )
        self.assertEqual(output, "")
