import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/migrate_review_v2.py"
SPEC = importlib.util.spec_from_file_location("migrate_review", SCRIPT)
migration = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(migration)
PREFIX = "The-Resonance-Team/.github/.github/workflows/"
BASE = "on:\n  pull_request:\n    types: [opened, ready_for_review, reopened]\njobs:\n"


class MigrationTests(unittest.TestCase):
    def test_only_review_refs_and_events_change(self):
        source = (
            BASE
            + f"  review:\n    uses: {PREFIX}ai-review.yml@v1\n  ci:\n    uses: {PREFIX}ci-bun.yml@v1\n"
        )
        result, count = migration.migrate(source, 1)
        self.assertEqual(count, 1)
        self.assertIn("ai-review.yml@v2", result)
        self.assertIn("ci-bun.yml@v1", result)
        self.assertIn("synchronize", result)

    def test_sha_and_inline_major_comment_are_migrated_without_stale_comment(self):
        source = BASE + f"  review:\n    uses: {PREFIX}ai-review.yml@{'a' * 40} # v1\n"
        result, _ = migration.migrate(source, 1)
        self.assertIn("ai-review.yml@v2\n", result)
        self.assertNotIn("# v1", result)

    def test_reference_count_is_checked_before_writing(self):
        with self.assertRaisesRegex(ValueError, "reference count"):
            migration.migrate(BASE + f"    uses: {PREFIX}ai-review.yml@v1\n", 2)

    def test_second_run_is_idempotent(self):
        source = BASE + f"    uses: {PREFIX}ai-review.yml@v1\n"
        result, _ = migration.migrate(source, 1)
        self.assertEqual(migration.migrate(result, 1), (result, 0))

    def test_already_v2_requires_actual_migrated_event_list(self):
        source = (
            "on:\n  pull_request:\n"
            "    # synchronize converted_to_draft\n"
            "    types: [opened, ready_for_review, reopened]\n"
            "jobs:\n"
            f"  review:\n    uses: {PREFIX}ai-review.yml@v2\n"
        )
        with self.assertRaisesRegex(ValueError, "automatic PR event list"):
            migration.migrate(source, 1)

    def test_failure_suppression_requires_manual_review(self):
        source = (
            BASE + f"    uses: {PREFIX}ai-review.yml@v1\n    continue-on-error: true\n"
        )
        with self.assertRaisesRegex(ValueError, "hides workflow failures"):
            migration.migrate(source, 1)
