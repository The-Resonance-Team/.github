"""Exercise the model picker CLI with catalog data at its network boundary."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/pick-free-model.ts"


class PlanTests(unittest.TestCase):
    def test_pr_410_primary_max_is_not_copied_to_incompatible_free_models(self):
        def model(date, efforts=None):
            entry = {
                "tool_call": True,
                "release_date": date,
                "cost": {"input": 0, "output": 0},
            }
            if efforts:
                entry["reasoning_options"] = [{"type": "effort", "values": efforts}]
            return entry

        catalog = {
            "opencode": {
                "models": {
                    "deepseek-v4.1-flash-free": model("2026-12-01", ["low", "max"]),
                    "hy4-flash-free": model("2026-11-01"),
                    "narrow-free": model("2026-10-01", ["low", "high"]),
                }
            }
        }
        with tempfile.TemporaryDirectory() as folder:
            preload = Path(folder) / "catalog.ts"
            preload.write_text(
                "globalThis.fetch = async (url) => {"
                "if (url !== 'https://models.dev/api.json') "
                "throw new Error('unexpected network');"
                "return Response.json(" + json.dumps(catalog) + ");};"
            )
            process = subprocess.run(
                ["bun", "--no-env-file", "--preload", str(preload), str(SCRIPT)],
                env=dict(
                    os.environ,
                    OPENCODE_MODEL="opencode/deepseek-v4.1-flash-free",
                    OPENCODE_VARIANT="max",
                    OPENCODE_DIFF_LINES="53873",
                    OPENCODE_MODEL_POLICY="free-first",
                ),
                capture_output=True,
                text=True,
                timeout=5,
            )
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertIn("variant=max\n", process.stdout)
        self.assertIn(
            "candidates=opencode/deepseek-v4.1-flash-free#max%0A"
            "opencode/hy4-flash-free%0Aopencode/narrow-free#high\n",
            process.stdout,
        )
        self.assertNotIn("hy4-flash-free#max", process.stdout)
