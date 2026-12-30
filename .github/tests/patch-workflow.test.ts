import { expect, test } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import action from "../actions/opencode-review/action.yml";

const commit = action.runs.steps.find(
  (s) => s.name === "Commit and push patch",
);

test("a patch touching a workflow is left for a maintainer without pushing a subset", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-patch-"));
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync({ cmd: ["git", ...args], cwd: dir });
      expect(result.exitCode).toBe(0);
      return result.stdout.toString();
    };
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "base",
      "--allow-empty",
    );
    const base = git("rev-parse", "HEAD").trim();
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "name: changed\n");
    writeFileSync(join(dir, "app.txt"), "companion change");
    const result = Bun.spawnSync({
      cmd: ["bash", "-c", commit.run],
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        GITHUB_STEP_SUMMARY: join(dir, ".git/summary"),
        REVIEW_BASE_SHA: base,
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("::warning::");
    expect(readFileSync(join(dir, ".git/summary"), "utf8")).toContain(
      "maintainer",
    );
    expect(git("rev-parse", "HEAD").trim()).toBe(base);
    expect(git("status", "--porcelain")).toContain("app.txt");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow edits committed by the agent still block the patch", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-patch-"));
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync({ cmd: ["git", ...args], cwd: dir });
      expect(result.exitCode).toBe(0);
      return result.stdout.toString();
    };
    const commitAll = (message: string) => {
      git("add", "-A");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "-m",
        message,
      );
    };
    git("init", "-q");
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "name: original\n");
    writeFileSync(join(dir, "app.txt"), "original\n");
    commitAll("base");
    const base = git("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, ".github/workflows/ci.yml"), "name: changed\n");
    writeFileSync(join(dir, "app.txt"), "committed change\n");
    commitAll("agent commit");
    writeFileSync(join(dir, "other.txt"), "remaining change\n");
    const head = git("rev-parse", "HEAD").trim();
    const result = Bun.spawnSync({
      cmd: ["bash", "-c", commit.run],
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        GITHUB_STEP_SUMMARY: join(dir, ".git/summary"),
        REVIEW_BASE_SHA: base,
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("::warning::");
    expect(readFileSync(join(dir, ".git/summary"), "utf8")).toContain(
      "maintainer",
    );
    expect(git("rev-parse", "HEAD").trim()).toBe(head);
    expect(git("status", "--porcelain")).toContain("other.txt");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
