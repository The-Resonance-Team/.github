/**
 * Post an OpenCode review report to a pull request.
 *
 * The report is markdown: a human summary followed by a JSON findings array
 * between the marker comments written by the review prompt. Posting keeps one
 * sticky summary comment (with severity counts, a findings table and a
 * coverage line), submits every inline finding in a single review event, and
 * minimizes earlier bot comments so re-runs do not pile up. A finding whose
 * line is not part of the diff falls back to a summary bullet.
 */

const API = "https://api.github.com";
const SUMMARY_MARKER = "<!-- opencode-review -->";
const INLINE_MARKER = "<!-- opencode-review-inline -->";
const FINDINGS_START = "<!-- opencode-findings:start -->";
const FINDINGS_END = "<!-- opencode-findings:end -->";
const REPORT_MARKER = "<!-- opencode-report -->";
const TABLE_LIMIT = 40;

export interface Finding {
  path: string;
  line: number;
  severity: string;
  body: string;
}

export interface ParsedReport {
  summary: string;
  findings: Finding[];
}

export interface DiffStats {
  files: number;
  changedLines: number;
}

export interface PostResult {
  posted: number;
  failed: number;
  fallback: Finding[];
}

function stripFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```$/, "")
    .trim();
}

export function parseReport(markdown: string, strict = false): ParsedReport {
  // The agent prints its running commentary too; only its final answer,
  // delimited by the report marker, is the report.
  const reportAt = markdown.lastIndexOf(REPORT_MARKER);
  const body =
    reportAt === -1 ? markdown : markdown.slice(reportAt + REPORT_MARKER.length);
  const start = body.lastIndexOf(FINDINGS_START);
  const end = start === -1 ? -1 : body.indexOf(FINDINGS_END, start);
  if (strict && (reportAt === -1 || start === -1 || end === -1)) {
    throw new Error("Incomplete review report");
  }
  if (start === -1 || end === -1 || end < start) {
    return { summary: body.trim(), findings: [] };
  }
  const summary = body.slice(0, start).trim();
  const raw = stripFence(body.slice(start + FINDINGS_START.length, end));
  let findings: Finding[] = [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      findings = parsed.flatMap((entry): Finding[] => {
        if (typeof entry !== "object" || entry === null) return [];
        const value = entry as Record<string, unknown>;
        const line = Number(value.line);
        if (
          typeof value.path !== "string" ||
          !value.path ||
          !Number.isInteger(line) ||
          line <= 0 ||
          typeof value.body !== "string" ||
          !value.body
        ) {
          return [];
        }
        return [
          {
            path: value.path,
            line,
            severity: typeof value.severity === "string" ? value.severity : "minor",
            body: value.body,
          },
        ];
      });
    }
    if (strict && (!summary || !Array.isArray(parsed) || parsed.length !== findings.length)) {
      throw new Error("Incomplete review report");
    }
  } catch {
    if (strict) throw new Error("Incomplete review report");
    findings = [];
  }
  return { summary, findings };
}

const SEVERITY_ORDER = ["critical", "major", "minor"];

function severityRank(severity: string): number {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

/** Finding counts per severity, most serious first; unknown labels sort last. */
export function severityCounts(findings: Finding[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    const severity = finding.severity.trim().toLowerCase() || "minor";
    counts.set(severity, (counts.get(severity) ?? 0) + 1);
  }
  return [...counts.entries()].sort(
    (a, b) => severityRank(a[0]) - severityRank(b[0]) || a[0].localeCompare(b[0])
  );
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

function cell(text: string): string {
  return truncate(collapse(text), 120).replace(/\|/g, "\\|");
}

/** Compact path:line | severity | one-line issue table. */
export function findingsTable(findings: Finding[], limit = TABLE_LIMIT): string {
  if (findings.length === 0) return "";
  const rows = findings
    .slice(0, limit)
    .map(
      (finding) =>
        `| \`${cell(finding.path)}:${finding.line}\` | ${cell(finding.severity)} | ${cell(finding.body)} |`
    );
  const lines = ["| Location | Severity | Issue |", "| --- | --- | --- |", ...rows];
  if (findings.length > limit) {
    lines.push("", `_… and ${findings.length - limit} more finding(s)._`);
  }
  return lines.join("\n");
}

/** Explicit coverage line; stats is null when the PR files could not be read. */
export function coverageLine(stats: DiffStats | null, findings: number): string {
  const scope = stats
    ? `${stats.files} files, ${stats.changedLines} changed lines`
    : "the pull request diff";
  const tail =
    findings > 0
      ? `${findings} finding(s) listed above, nothing else found`
      : "nothing else found";
  return `**Coverage:** reviewed ${scope}; ${tail}.`;
}

/** Bullets for findings GitHub refused to attach to a diff line. */
export function fallbackSection(findings: Finding[]): string {
  if (findings.length === 0) return "";
  return [
    "### Findings that could not be posted inline",
    "",
    ...findings.map(
      (finding) =>
        `- **${finding.severity}** \`${finding.path}:${finding.line}\` - ${truncate(collapse(finding.body), 400)}`
    ),
  ].join("\n");
}

function token(): string {
  const value = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!value) throw new Error("GH_TOKEN is required");
  return value;
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await api(path, init);
  if (!response.ok) {
    throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

interface IssueComment {
  id: number;
  body?: string;
  user?: { login?: string; type?: string };
}

interface ReviewComment {
  id: number;
  node_id: string;
  body?: string;
  user?: { login?: string; type?: string };
}

async function headSha(repo: string, pr: string): Promise<string> {
  const data = await apiJson<{ head: { sha: string } }>(
    `/repos/${repo}/pulls/${pr}`
  );
  return data.head.sha;
}

/** Files and changed lines in the PR diff, or null when it cannot be read. */
async function diffStats(repo: string, pr: string): Promise<DiffStats | null> {
  try {
    let files = 0;
    let changedLines = 0;
    for (let page = 1; page <= 10; page += 1) {
      const batch = await apiJson<Array<{ additions?: number; deletions?: number }>>(
        `/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`
      );
      for (const file of batch) {
        files += 1;
        changedLines += (file.additions ?? 0) + (file.deletions ?? 0);
      }
      if (batch.length < 100) break;
    }
    return { files, changedLines };
  } catch {
    return null;
  }
}

async function upsertSummary(
  repo: string,
  pr: string,
  body: string
): Promise<void> {
  const comments = await apiJson<IssueComment[]>(
    `/repos/${repo}/issues/${pr}/comments?per_page=100`
  );
  const existing = comments.find((c) => c.body?.includes(SUMMARY_MARKER));
  if (existing) {
    await apiJson(`/repos/${repo}/issues/comments/${existing.id}`, {
      method: "PATCH",
      body: JSON.stringify({ body }),
    });
    return;
  }
  await apiJson(`/repos/${repo}/issues/${pr}/comments`, {
    method: "POST",
    body: JSON.stringify({ body }),
  });
}

async function minimizeEarlierInline(repo: string, pr: string): Promise<void> {
  const comments = await apiJson<ReviewComment[]>(
    `/repos/${repo}/pulls/${pr}/comments?per_page=100`
  );
  const stale = comments.filter(
    (c) =>
      c.body?.includes(INLINE_MARKER) &&
      c.user?.type === "Bot" &&
      c.node_id
  );
  for (const comment of stale) {
    await apiJson("/graphql", {
      method: "POST",
      body: JSON.stringify({
        query: `mutation($id: ID!) { minimizeComment(input: { subjectId: $id, classifier: OUTDATED }) { minimizedComment { isMinimized } } }`,
        variables: { id: comment.node_id },
      }),
    }).catch(() => undefined);
  }
}

function inlineBody(finding: Finding): string {
  return `${INLINE_MARKER}\n**${finding.severity}** ${finding.body}`;
}

/** One review event carrying every inline comment. */
async function submitReview(
  repo: string,
  pr: string,
  commit: string,
  findings: Finding[]
): Promise<Response> {
  return api(`/repos/${repo}/pulls/${pr}/reviews`, {
    method: "POST",
    body: JSON.stringify({
      commit_id: commit,
      event: "COMMENT",
      body: `${INLINE_MARKER}\nInline findings from the OpenCode review.`,
      comments: findings.map((finding) => ({
        path: finding.path,
        line: finding.line,
        side: "RIGHT",
        body: inlineBody(finding),
      })),
    }),
  });
}

/** Single-comment fallback for findings the batched review could not place. */
async function submitComment(
  repo: string,
  pr: string,
  commit: string,
  finding: Finding
): Promise<Response> {
  return api(`/repos/${repo}/pulls/${pr}/comments`, {
    method: "POST",
    body: JSON.stringify({
      body: inlineBody(finding),
      commit_id: commit,
      path: finding.path,
      line: finding.line,
      side: "RIGHT",
    }),
  });
}

async function postInline(
  repo: string,
  pr: string,
  commit: string,
  findings: Finding[],
  max: number
): Promise<PostResult> {
  const capped = findings.slice(0, max);
  if (capped.length === 0) return { posted: 0, failed: 0, fallback: [] };
  const response = await submitReview(repo, pr, commit, capped);
  if (response.ok) return { posted: capped.length, failed: 0, fallback: [] };
  if (response.status !== 422) {
    return { posted: 0, failed: capped.length, fallback: [] };
  }
  // 422 means at least one comment's line is not part of the diff and GitHub
  // rejects the whole review, so retry each finding alone; the ones it still
  // refuses become summary bullets instead of disappearing.
  let posted = 0;
  let failed = 0;
  const fallback: Finding[] = [];
  for (const finding of capped) {
    const single = await submitComment(repo, pr, commit, finding);
    if (single.ok) posted += 1;
    else if (single.status === 422) fallback.push(finding);
    else failed += 1;
  }
  return { posted, failed, fallback };
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  const countOnly = args[0] === "--count-only";
  const path = countOnly ? args[1] : args[args.indexOf("--report") + 1];
  if (!path) {
    console.error("usage: post-review.ts --report <file> | --count-only <file>");
    process.exit(2);
  }
  const markdown = await Bun.file(path).text();
  if (countOnly) {
    try {
      console.log(parseReport(markdown, true).findings.length);
    } catch {
      // A data error is distinct from a missing file or a broken runtime.
      process.exit(65);
    }
    return;
  }
  const report = parseReport(markdown, true);

  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR;
  if (!repo || !pr) throw new Error("GITHUB_REPOSITORY and PR are required");
  const max = Number(process.env.MAX_INLINE ?? "30") || 30;

  const commit = await headSha(repo, pr);
  await minimizeEarlierInline(repo, pr);
  const stats = await diffStats(repo, pr);
  const { posted, failed, fallback } = await postInline(
    repo,
    pr,
    commit,
    report.findings,
    max
  );

  const model = process.env.MODEL?.trim();
  const variant = process.env.VARIANT?.trim();
  const meta = [
    model ? `model: \`${model}${variant ? `#${variant}` : ""}\`` : "",
    `${report.findings.length} finding(s)`,
    posted ? `${posted} inline` : "",
    failed ? `${failed} inline failed` : "",
    fallback.length ? `${fallback.length} in summary` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const counts = severityCounts(report.findings);
  const parts = [
    SUMMARY_MARKER,
    "## OpenCode review",
    "",
    report.summary || "_No summary produced._",
  ];
  if (counts.length) {
    parts.push("", `**Severity:** ${counts.map(([name, count]) => `${count} ${name}`).join(" · ")}`);
  }
  const table = findingsTable(report.findings);
  if (table) parts.push("", table);
  parts.push("", coverageLine(stats, report.findings.length));
  const fallbackBody = fallbackSection(fallback);
  if (fallbackBody) parts.push("", fallbackBody);
  if (meta) parts.push("", `<sub>${meta}</sub>`);
  await upsertSummary(repo, pr, parts.join("\n").trimEnd());
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
