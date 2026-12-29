#!/usr/bin/env python3
"""Migrate one inspected AI-review caller; dry-run unless --write is supplied."""

import argparse
import json
import re
from pathlib import Path

REF = re.compile(
    r"(The-Resonance-Team/\.github/\.github/(?:workflows/ai-review(?:-patch)?\.yml|actions/opencode-review))"
    r"@(?:v1|[0-9a-f]{40})(?:[ \t]+#[ \t]*v1\b)?"
)
EVENTS = re.compile(
    r"(^[ \t]+types: )\[opened, ready_for_review, reopened\]", re.MULTILINE
)
MIGRATED_EVENTS = re.compile(
    r"(^[ \t]+types: )\[opened, synchronize, ready_for_review, reopened, converted_to_draft\]",
    re.MULTILINE,
)
FAILURE_SUPPRESSION = re.compile(r"continue-on-error:[ \t]*true")


def migrate(text, expected):
    matches = list(REF.finditer(text))
    migrated_ref = re.compile(REF.pattern.split(r"@(?:v1")[0] + r"@v2\b")
    if not matches and expected > 0 and len(migrated_ref.findall(text)) == expected:
        if len(MIGRATED_EVENTS.findall(text)) != 1:
            raise ValueError("expected exactly one automatic PR event list")
        if FAILURE_SUPPRESSION.search(text):
            raise ValueError("caller hides workflow failures; requires manual review")
        return text, 0
    if len(matches) != expected or expected < 1:
        raise ValueError("AI-review reference count differs from inspected inventory")
    updated = REF.sub(r"\1@v2", text)
    updated, event_count = EVENTS.subn(
        r"\1[opened, synchronize, ready_for_review, reopened, converted_to_draft]",
        updated,
    )
    if event_count != 1:
        raise ValueError("expected exactly one automatic PR event list")
    if FAILURE_SUPPRESSION.search(updated):
        raise ValueError("caller hides workflow failures; requires manual review")
    return updated, len(matches)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, required=True)
    parser.add_argument("--expect", type=int, required=True)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    before = args.file.read_text()
    after, references = migrate(before, args.expect)
    if args.write and after != before:
        args.file.write_text(after)
    print(
        json.dumps(
            {
                "changed": after != before,
                "references": references,
                "written": args.write,
            }
        )
    )


if __name__ == "__main__":
    main()
