#!/usr/bin/env python3
"""Skip only small text changes outside conservative sensitivity exclusions."""

import json
import os
import re
import subprocess
from pathlib import Path

MAX_FILES = 2
SENSITIVE_DIRS = {
    ".github",
    ".gitlab",
    ".circleci",
    ".husky",
    "auth",
    "authentication",
    "authorization",
    "security",
    "permissions",
    "policies",
    "policy",
    "iam",
    "infra",
    "infrastructure",
    "terraform",
    "migrations",
    "docker",
    "helm",
    "k8s",
    "kubernetes",
    "ansible",
    "deploy",
    "deployments",
    "manifests",
    "scripts",
    "tools",
    "ci",
}
SENSITIVE_NAMES = {
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "uv.lock",
    "poetry.lock",
    "pyproject.toml",
    "pipfile",
    "pipfile.lock",
    "cargo.toml",
    "cargo.lock",
    "go.mod",
    "go.sum",
    "gemfile",
    "gemfile.lock",
    "composer.json",
    "composer.lock",
    ".gitlab-ci.yml",
    ".gitlab-ci.yaml",
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
    "helmfile.yaml",
    "helmfile.yml",
    "chart.yaml",
    ".npmrc",
    ".gitmodules",
    ".gitconfig",
}
# Underscores are identifier separators, not word boundaries: allow them on
# either side so snake_case and UPPER_CASE names (is_admin, ACCESS_TOKEN) match.
RISKY_TEXT = re.compile(
    r"(?<![a-z0-9])(auth\w*|permission\w*|isadmin|admin\w*|secret\w*|password\w*|token\w*|"
    r"key\w*|credential\w*|id_rsa|bearer|"
    r"csrf|cors|sudo|chmod|curl|wget|eval|exec\w*|spawn\w*|bypass\w*|tls|ssl)(?![a-z0-9])",
    re.IGNORECASE,
)
# Split camelCase and acronym-to-word boundaries before matching so identifiers
# such as getAuthToken, setPermissions, OAuthToken and APIKey are inspected by
# their component words rather than treated as a single opaque token.
CAMEL_BOUNDARIES = (
    re.compile(r"(?<=[a-z0-9])(?=[A-Z])"),
    re.compile(r"(?<=[A-Z])(?=[A-Z][a-z])"),
)


def sensitive_text(text):
    for boundary in CAMEL_BOUNDARIES:
        text = boundary.sub(" ", text)
    return bool(RISKY_TEXT.search(text))


def count(value):
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def sensitive_mode(mode):
    return mode is not None and str(mode) != "100644"


def sensitive(path):
    if not isinstance(path, str) or not path or "\\" in path or path.startswith("/"):
        return True
    parts = path.lower().split("/")
    if ".." in parts or any(part in SENSITIVE_DIRS for part in parts[:-1]):
        return True
    name = parts[-1]
    if any(
        word in path.lower()
        for word in (
            "auth",
            "security",
            "permission",
            "policy",
            "credential",
            "secret",
            "token",
            "password",
        )
    ):
        return True
    if name in SENSITIVE_NAMES or name.startswith(
        (".env", "dockerfile", "docker-compose", "compose.", "requirements", "pipfile")
    ):
        return True
    if name.endswith(
        (".sh", ".bash", ".ps1", ".sql", ".tf", ".tfvars", ".prisma", ".pem", ".key")
    ):
        return True
    return bool(
        re.search(
            r"(^|[._-])(auth\w*|security|permissions?|policy|policies)([._-]|$)", name
        )
    )


def should_review(pr, files, max_lines=10, force=False, expected_head=""):
    if force:
        return True, "explicit review request"
    if not count(max_lines) or max_lines == 0:
        return True, "small-change filter disabled or invalid"
    if not isinstance(pr, dict) or not isinstance(files, list):
        return True, "change metadata unavailable"
    values = [pr.get(name) for name in ("additions", "deletions", "changed_files")]
    if not all(count(value) for value in values):
        return True, "change counts unavailable"
    additions, deletions, changed = values
    total = additions + deletions
    if not 1 <= total <= max_lines or not 1 <= changed <= MAX_FILES:
        return True, "change exceeds small-change limits"
    head_info = pr.get("head")
    head = head_info.get("sha") if isinstance(head_info, dict) else None
    if (
        not isinstance(head, str)
        or not head
        or (expected_head and head != expected_head)
    ):
        return True, "head changed or is unknown"
    if len(files) != changed:
        return True, "file list is incomplete"
    actual_additions = actual_deletions = 0
    for entry in files:
        if (
            not isinstance(entry, dict)
            or entry.get("status") != "modified"
            or entry.get("previous_filename")
        ):
            return True, "structural or unknown file change"
        if sensitive(entry.get("filename")):
            return True, "sensitive path"
        if sensitive_mode(entry.get("mode")) or sensitive_mode(
            entry.get("previous_mode")
        ):
            return True, "executable or non-regular file"
        patch = entry.get("patch")
        if not isinstance(patch, str) or not patch.startswith("@@"):
            return True, "text patch unavailable"
        added = [line[1:] for line in patch.splitlines() if line.startswith("+")]
        deleted = [line[1:] for line in patch.splitlines() if line.startswith("-")]
        if sensitive_text("\n".join(added + deleted)):
            return True, "security-sensitive changed text"
        if not count(entry.get("additions")) or not count(entry.get("deletions")):
            return True, "file counts unavailable"
        if entry.get("additions") != len(added) or entry.get("deletions") != len(
            deleted
        ):
            return True, "patch counts are incomplete"
        actual_additions += len(added)
        actual_deletions += len(deleted)
    if (actual_additions, actual_deletions) != (additions, deletions):
        return True, "pull request counts are inconsistent"
    return False, f"small safe change: {total} changed lines in {changed} file(s)"


def api(endpoint):
    result = subprocess.run(
        ["gh", "api", endpoint], capture_output=True, text=True, check=True, timeout=20
    )
    return json.loads(result.stdout)


def tree_modes(repo, ref):
    tree = api(f"repos/{repo}/git/trees/{ref}?recursive=1")
    if (
        not isinstance(tree, dict)
        or tree.get("truncated")
        or not isinstance(tree.get("tree"), list)
    ):
        return None
    modes = {}
    for item in tree["tree"]:
        if (
            isinstance(item, dict)
            and item.get("type") == "blob"
            and isinstance(item.get("path"), str)
            and isinstance(item.get("mode"), str)
        ):
            modes[item["path"]] = item["mode"]
    return modes


def add_tree_modes(repo, pr, files):
    head = pr.get("head")
    base = pr.get("base")
    head_sha = head.get("sha") if isinstance(head, dict) else None
    base_sha = base.get("sha") if isinstance(base, dict) else None
    if (
        not isinstance(head_sha, str)
        or not head_sha
        or not isinstance(base_sha, str)
        or not base_sha
    ):
        raise ValueError("commit modes unavailable")
    head_modes = tree_modes(repo, head_sha)
    base_modes = tree_modes(repo, base_sha)
    if head_modes is None or base_modes is None:
        raise ValueError("file modes unavailable")
    for entry in files:
        if not isinstance(entry, dict):
            continue
        filename = entry.get("filename")
        previous = entry.get("previous_filename") or filename
        if "mode" not in entry:
            entry["mode"] = head_modes.get(filename, "unknown")
        if "previous_mode" not in entry:
            entry["previous_mode"] = base_modes.get(previous, "unknown")


def main():
    try:
        max_lines = int(os.getenv("MAX_LINES", "10"))
        force_value = os.getenv("FORCE_REVIEW", "false").lower()
        if force_value not in ("true", "false"):
            raise ValueError("invalid force flag")
        force = force_value == "true"
        if force or max_lines <= 0:
            decision = should_review(None, None, max_lines, force)
        else:
            repo = os.environ["GITHUB_REPOSITORY"]
            pr_number = os.environ["PR_NUMBER"]
            if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not pr_number.isdecimal():
                raise ValueError("invalid pull request location")
            endpoint = f"repos/{repo}/pulls/{pr_number}"
            pr = api(endpoint)
            files = []
            counts = [
                pr.get(name) for name in ("additions", "deletions", "changed_files")
            ]
            if (
                all(count(value) for value in counts)
                and sum(counts[:2]) <= max_lines
                and 1 <= counts[2] <= MAX_FILES
            ):
                files = api(endpoint + "/files?per_page=100")
                if isinstance(files, list) and any(
                    isinstance(entry, dict)
                    and ("mode" not in entry or "previous_mode" not in entry)
                    for entry in files
                ):
                    add_tree_modes(repo, pr, files)
            decision = should_review(
                pr, files, max_lines, expected_head=os.getenv("EXPECTED_HEAD", "")
            )
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        subprocess.SubprocessError,
    ):
        decision = True, "scope check unavailable; review retained"
    run, reason = decision
    output = f"run={str(run).lower()}\nreason={reason}\n"
    if os.getenv("GITHUB_OUTPUT"):
        with Path(os.environ["GITHUB_OUTPUT"]).open("a") as stream:
            stream.write(output)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as stream:
            stream.write(f"AI review scope: {reason}.\n")
    print(output, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
