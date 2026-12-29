"""Free-first runtime fallback regressions (2026-12-30)."""

import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
SPEC = importlib.util.spec_from_file_location(
    "review_runner", ROOT / "scripts/review_runner.py"
)


class RoutingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.runner = importlib.util.module_from_spec(SPEC)
        SPEC.loader.exec_module(cls.runner)

    def route(self, outcomes, picks=None, candidates=None, keys=None):
        trace = []

        def attempt(ref, key):
            trace.append(("attempt", ref, key))
            return outcomes[(ref, key)]

        def go_pick(key):
            trace.append(("go-pick", key))
            ref = (picks or {}).get(key)
            if isinstance(ref, Exception):
                raise ref
            return ref

        result = self.runner.route(
            candidates or ["opencode/first", "opencode/big-pickle"],
            keys or ["key"],
            attempt,
            go_pick,
        )
        return result, trace

    def test_free_success_never_checks_or_uses_go(self):
        result, trace = self.route({("opencode/first", "key"): "success"})
        self.assertEqual(result, ("opencode/first", "key"))
        self.assertEqual(trace, [("attempt", "opencode/first", "key")])

    def test_next_free_candidate_before_go(self):
        result, trace = self.route(
            {
                ("opencode/first", "key"): "unavailable",
                ("opencode/big-pickle", "key"): "success",
            }
        )
        self.assertEqual(result[0], "opencode/big-pickle")
        self.assertFalse(any(item[0] == "go-pick" for item in trace))

    def test_go_only_after_all_free_candidates_and_keys(self):
        refs = ["opencode/first", "opencode/big-pickle"]
        keys = ["one", "two"]
        outcomes = {(ref, key): "unavailable" for ref in refs for key in keys}
        outcomes[("opencode-go/hy4-flash", "two")] = "success"
        result, trace = self.route(
            outcomes,
            {"one": RuntimeError("no Go"), "two": "opencode-go/hy4-flash"},
            keys=keys,
        )
        self.assertEqual(result, ("opencode-go/hy4-flash", "two"))
        self.assertEqual(
            trace[:4], [("attempt", ref, key) for ref in refs for key in keys]
        )
        self.assertEqual(trace[4:6], [("go-pick", "one"), ("go-pick", "two")])

    def test_unknown_failure_does_not_authorize_paid_fallback(self):
        with self.assertRaisesRegex(RuntimeError, "fatal"):
            self.route({("opencode/first", "key"): "fatal"})

    def test_partial_free_output_still_tries_later_free_routes(self):
        result, trace = self.route(
            {
                ("opencode/first", "key"): "partial",
                ("opencode/big-pickle", "key"): "success",
            }
        )
        self.assertEqual(result, ("opencode/big-pickle", "key"))
        self.assertEqual(
            trace,
            [
                ("attempt", "opencode/first", "key"),
                ("attempt", "opencode/big-pickle", "key"),
            ],
        )

    def test_partial_free_output_still_allows_go_after_all_free_routes(self):
        result, trace = self.route(
            {
                ("opencode/first", "key"): "partial",
                ("opencode/big-pickle", "key"): "unavailable",
                ("opencode-go/hy4-flash", "key"): "success",
            },
            {"key": "opencode-go/hy4-flash"},
        )
        self.assertEqual(result, ("opencode-go/hy4-flash", "key"))
        self.assertEqual(trace[-1], ("attempt", "opencode-go/hy4-flash", "key"))

    def test_partial_go_output_never_retries_another_paid_attempt(self):
        with self.assertRaisesRegex(RuntimeError, "partial Go"):
            self.route(
                {
                    ("opencode/first", "key"): "unavailable",
                    ("opencode/big-pickle", "key"): "unavailable",
                    ("opencode-go/hy4-flash", "key"): "partial",
                },
                {"key": "opencode-go/hy4-flash"},
            )

    def test_no_go_after_free_exhaustion_is_a_real_failure(self):
        with self.assertRaisesRegex(RuntimeError, "No available"):
            self.route(
                {
                    ("opencode/first", "key"): "unavailable",
                    ("opencode/big-pickle", "key"): "unavailable",
                },
                {"key": RuntimeError("no Go")},
            )

    def test_empty_primary_goes_directly_to_required_fallback(self):
        calls = []
        result = self.runner.route(
            [],
            ["key"],
            lambda ref, key: calls.append((ref, key)) or "success",
            lambda key: "opencode-go/hy4-flash",
        )
        self.assertEqual(result, ("opencode-go/hy4-flash", "key"))
        self.assertEqual(calls, [("opencode-go/hy4-flash", "key")])

    def test_go_failure_never_escalates_to_an_expensive_model(self):
        with self.assertRaisesRegex(RuntimeError, "No available"):
            self.runner.route(
                [],
                ["key"],
                lambda ref, key: "unavailable",
                lambda key: "opencode-go/hy4-flash",
            )


if __name__ == "__main__":
    unittest.main()
