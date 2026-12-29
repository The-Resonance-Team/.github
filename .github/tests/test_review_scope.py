"""Regression coverage for small-change AI-review filtering (2026-12-30)."""

import copy
import importlib.util
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "review_scope", ROOT / "scripts/review_scope.py"
)
scope = importlib.util.module_from_spec(SPEC)


def change(lines=2, path="docs/usage.md"):
    added = lines // 2
    deleted = lines - added
    pr = {
        "additions": added,
        "deletions": deleted,
        "changed_files": 1,
        "head": {"sha": "head"},
    }
    entry = {
        "filename": path,
        "status": "modified",
        "mode": "100644",
        "previous_mode": "100644",
        "additions": added,
        "deletions": deleted,
    }
    entry["patch"] = "@@ -1 +1 @@\n" + "\n".join(
        ["+updated wording"] * added + ["-old wording"] * deleted
    )
    return pr, [entry]


class ScopeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        SPEC.loader.exec_module(scope)

    def test_small_safe_text_change_skips(self):
        self.assertFalse(scope.should_review(*change())[0])

    def test_ten_lines_skip_eleven_review(self):
        self.assertFalse(scope.should_review(*change(10))[0])
        self.assertTrue(scope.should_review(*change(11))[0])

    def test_more_than_two_files_reviews(self):
        pr, files = change()
        pr["changed_files"] = 3
        self.assertTrue(scope.should_review(pr, files)[0])

    def test_two_files_skip_only_when_all_counts_match(self):
        pr, files = change()
        pr.update(additions=2, deletions=2, changed_files=2)
        files.append(copy.deepcopy(files[0]))
        files[1]["filename"] = "docs/setup.md"
        self.assertFalse(scope.should_review(pr, files)[0])
        pr["additions"] += 1
        self.assertTrue(scope.should_review(pr, files)[0])

    def test_sensitive_one_line_changes_review(self):
        for name in (
            ".github/workflows/ci.yml",
            "src/auth.ts",
            "src/security/check.ts",
            "src/permissions/edit.ts",
            "package.json",
            "bun.lock",
            "infra/service.conf",
            "db/migrations/one.sql",
            "scripts/deploy.py",
            ".env.production",
            "Dockerfile",
            ".gitlab-ci.yml",
            "docker-compose.yml",
            "compose.yaml",
            "helm/values.yaml",
            "k8s/deployment.yaml",
            "Pipfile",
            "Pipfile.lock",
        ):
            with self.subTest(path=name):
                self.assertTrue(scope.should_review(*change(1, name))[0])

    def test_sensitive_changed_text_reviews(self):
        pr, files = change()
        files[0]["patch"] = "@@ -1 +1 @@\n+isAdmin = true\n-isAdmin = false"
        self.assertTrue(scope.should_review(pr, files)[0])

    def test_sensitive_identifier_changed_text_reviews(self):
        for line in (
            "+is_admin = True",
            "+ACCESS_TOKEN = '...'",
            "+client_secret = '...'",
            "+user_password = '...'",
            "+api_token = '...'",
            "+grant_admin_role()",
            "+ssl_cert = '...'",
            "-verify_tls = True",
            "+getAuthToken()",
            "+setPermissions(user)",
            "+userPasswordHash = hash",
            "+OAuthToken = value",
            "+getAdminRole()",
            "+APIKey = '...'",
            "+api_key = '...'",
            "+private_key = '...'",
            "+credential = '...'",
            "+id_rsa = '...'",
        ):
            with self.subTest(line=line):
                pr, files = change()
                files[0]["patch"] = f"@@ -1 +1 @@\n{line}\n-old value"
                reviewed, reason = scope.should_review(pr, files)
                self.assertTrue(reviewed, reason)
                self.assertEqual(reason, "security-sensitive changed text")

        pr, files = change()
        files[0]["patch"] = "@@ -1 +1 @@\n+user_name = 'Ada'\n-old value"
        self.assertFalse(scope.should_review(pr, files)[0])

    def test_missing_truncated_or_nontext_patch_reviews(self):
        for value in (None, "", "binary data", "@@ -1 +1 @@\n+only one line"):
            pr, files = change()
            files[0]["patch"] = value
            self.assertTrue(scope.should_review(pr, files)[0])

    def test_executable_or_non_regular_modes_review(self):
        for mode in ("100755", "120000", "160000", "unknown"):
            with self.subTest(mode=mode):
                pr, files = change()
                files[0]["mode"] = mode
                self.assertTrue(scope.should_review(pr, files)[0])
                pr, files = change()
                files[0]["previous_mode"] = mode
                self.assertTrue(scope.should_review(pr, files)[0])

    def test_added_removed_and_renamed_files_review(self):
        for status in ("added", "removed", "renamed", "copied"):
            pr, files = change()
            files[0]["status"] = status
            self.assertTrue(scope.should_review(pr, files)[0])

    def test_missing_or_invalid_counts_review(self):
        for value in (None, -1, True, "2"):
            pr, files = change()
            pr["additions"] = value
            self.assertTrue(scope.should_review(pr, files)[0])
        self.assertTrue(scope.should_review(None, None)[0])

    def test_incomplete_file_list_reviews(self):
        pr, _ = change()
        self.assertTrue(scope.should_review(pr, [])[0])

    def test_explicit_review_and_disabled_filter_never_skip(self):
        self.assertTrue(scope.should_review(*change(), force=True)[0])
        self.assertTrue(scope.should_review(*change(), max_lines=0)[0])

    def test_changed_or_unknown_head_reviews(self):
        self.assertTrue(scope.should_review(*change(), expected_head="new-head")[0])
        pr, files = change()
        pr.pop("head")
        self.assertTrue(scope.should_review(pr, files)[0])

    def test_api_failure_keeps_review_without_printing_stderr(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "output"
            env = {
                "GITHUB_REPOSITORY": "owner/repo",
                "PR_NUMBER": "1",
                "GITHUB_OUTPUT": str(output),
            }
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(
                    scope,
                    "api",
                    side_effect=subprocess.SubprocessError("private detail"),
                ),
            ):
                self.assertEqual(scope.main(), 0)
            self.assertIn("run=true", output.read_text())
            self.assertNotIn("private detail", output.read_text())

    def test_cli_records_skip_before_any_model_step(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "output"
            env = {
                "GITHUB_REPOSITORY": "owner/repo",
                "PR_NUMBER": "1",
                "GITHUB_OUTPUT": str(output),
            }
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(scope, "api", side_effect=change()),
            ):
                self.assertEqual(scope.main(), 0)
            self.assertIn("run=false", output.read_text())

    def test_cli_checks_git_tree_modes_when_file_entries_omit_them(self):
        pr, files = change()
        pr["base"] = {"sha": "base"}
        files[0].pop("mode")
        files[0].pop("previous_mode")
        trees = [
            {"tree": [{"path": "docs/usage.md", "type": "blob", "mode": "100644"}]},
            {"tree": [{"path": "docs/usage.md", "type": "blob", "mode": "100644"}]},
        ]
        for modes, expected in (
            (trees, "run=false"),
            (
                [
                    {
                        "tree": [
                            {
                                "path": "docs/usage.md",
                                "type": "blob",
                                "mode": "100755",
                            }
                        ]
                    },
                    trees[1],
                ],
                "run=true",
            ),
        ):
            with self.subTest(expected=expected), tempfile.TemporaryDirectory() as folder:
                output = Path(folder) / "output"
                env = {
                    "GITHUB_REPOSITORY": "owner/repo",
                    "PR_NUMBER": "1",
                    "GITHUB_OUTPUT": str(output),
                }
                with (
                    patch.dict(os.environ, env, clear=True),
                    patch.object(
                        scope,
                        "api",
                        side_effect=[
                            copy.deepcopy(pr),
                            copy.deepcopy(files),
                            *modes,
                        ],
                    ),
                ):
                    self.assertEqual(scope.main(), 0)
                self.assertIn(expected, output.read_text())


if __name__ == "__main__":
    unittest.main()
