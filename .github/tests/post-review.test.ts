import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  coverageLine,
  fallbackSection,
  findingsTable,
  parseReport,
  severityCounts,
  type Finding,
} from "../scripts/post-review";

function finding(over: Partial<Finding> = {}): Finding {
  return {
    path: "src/app.ts",
    line: 10,
    severity: "major",
    body: "The input is not validated.",
    ...over,
  };
}

test("the final report block is parsed into a summary and findings", () => {
  const report = parseReport(
    [
      "running commentary",
      "<!-- opencode-report -->",
      "Looks good overall.",
      "<!-- opencode-findings:start -->",
      '```json',
      '[{"path":"src/a.ts","line":3,"severity":"critical","body":"SQL injection."}]',
      "```",
      "<!-- opencode-findings:end -->",
    ].join("\n")
  );
  expect(report.summary).toBe("Looks good overall.");
  expect(report.findings).toEqual([
    { path: "src/a.ts", line: 3, severity: "critical", body: "SQL injection." },
  ]);
});

test("only the last report marker counts", () => {
  const report = parseReport(
    "<!-- opencode-report -->\nold\n<!-- opencode-report -->\nnew"
  );
  expect(report.summary).toBe("new");
});

test("entries without a usable path, line or body are dropped", () => {
  const report = parseReport(
    [
      "<!-- opencode-findings:start -->",
      JSON.stringify([
        { path: "ok.ts", line: 1, body: "kept" },
        { path: "", line: 1, body: "empty path" },
        { path: "x.ts", line: 0, body: "bad line" },
        { path: "x.ts", line: 2.5, body: "fractional line" },
        { path: "x.ts", line: 2, body: "" },
        null,
        "string",
      ]),
      "<!-- opencode-findings:end -->",
    ].join("\n")
  );
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]?.path).toBe("ok.ts");
  expect(report.findings[0]?.severity).toBe("minor");
});

test("invalid JSON leaves the summary and drops the findings", () => {
  const report = parseReport(
    "summary\n<!-- opencode-findings:start -->\n{not json\n<!-- opencode-findings:end -->"
  );
  expect(report.summary).toBe("summary");
  expect(report.findings).toEqual([]);
});

test("a report without markers is all summary", () => {
  expect(parseReport("  just prose  ")).toEqual({
    summary: "just prose",
    findings: [],
  });
});

test("severity counts are ordered critical, major, minor, then unknown", () => {
  expect(
    severityCounts([
      finding({ severity: "minor" }),
      finding({ severity: "Critical" }),
      finding({ severity: "weird" }),
      finding({ severity: "major" }),
      finding({ severity: "critical" }),
    ])
  ).toEqual([
    ["critical", 2],
    ["major", 1],
    ["minor", 1],
    ["weird", 1],
  ]);
});

test("the findings table is compact, escaped and capped", () => {
  expect(findingsTable([])).toBe("");
  const rows = findingsTable(
    [
      finding({
        path: "src/a.ts",
        line: 7,
        severity: "major",
        body: "First line.\nSecond line with a | pipe.",
      }),
    ],
    1
  );
  expect(rows).toContain("| `src/a.ts:7` | major | First line. Second line with a \\| pipe. |");
  expect(
    findingsTable([finding(), finding({ path: "b.ts" })], 1)
  ).toContain("… and 1 more finding(s).");
});

test("long issue text is truncated", () => {
  const table = findingsTable([finding({ body: "x".repeat(300) })]);
  expect(table).toContain("xxx…");
  expect(table).not.toContain("x".repeat(300));
});

test("the coverage line states files, changed lines and findings", () => {
  expect(coverageLine({ files: 3, changedLines: 42 }, 0)).toBe(
    "**Coverage:** reviewed 3 files, 42 changed lines; nothing else found."
  );
  expect(coverageLine({ files: 3, changedLines: 42 }, 2)).toBe(
    "**Coverage:** reviewed 3 files, 42 changed lines; 2 finding(s) listed above, nothing else found."
  );
  expect(coverageLine(null, 0)).toBe(
    "**Coverage:** reviewed the pull request diff; nothing else found."
  );
});

test("fallback bullets carry location, severity and a collapsed body", () => {
  expect(fallbackSection([])).toBe("");
  const section = fallbackSection([
    finding({ path: "src/b.ts", line: 9, severity: "critical", body: "a\n\nb" }),
  ]);
  expect(section).toContain("### Findings that could not be posted inline");
  expect(section).toContain("- **critical** `src/b.ts:9` - a b");
});

test("the runner rejects progress or truncated findings instead of reporting zero", () => {
  const start = "<!-- opencode-report -->\nChecked.\n<!-- opencode-findings:start -->\n";
  const end = "\n<!-- opencode-findings:end -->";
  for (const incomplete of [
    "private progress",
    start + "[",
    start + "[" + end,
    start + "{}" + end,
    start + "[{}]" + end,
    start + "[]" + end + "\n<!-- opencode-report -->\nnew partial report",
  ]) {
    expect(() => parseReport(incomplete, true)).toThrow("Incomplete review report");
  }
  expect(parseReport("progress\n" + start + "```json\n[]\n```" + end, true)).toEqual({
    summary: "Checked.",
    findings: [],
  });
});


test("posting rejects a truncated artifact before looking up the PR", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-post-"));
  try {
    const report = join(dir, "report.md");
    writeFileSync(report, "<!-- opencode-report -->\nProgress only.");
    const result = Bun.spawnSync({
      cmd: [process.execPath, join(import.meta.dir, "../scripts/post-review.ts"), "--report", report],
      env: { PATH: process.env.PATH },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("Incomplete review report");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
