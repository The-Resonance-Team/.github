/**
 * Post an OpenCode review report to a pull request.
 *
 * The report is markdown: a human summary followed by a JSON findings array
 * between the marker comments written by the review prompt. Posting keeps one
 * sticky summary comment, adds inline comments for findings that map to a
 * changed line, and minimizes earlier bot comments so re-runs do not pile up.
 */

const API = "https://api.github.com";
const SUMMARY_MARKER = "<!-- opencode-review -->";
const INLINE_MARKER = "<!-- opencode-review-inline -->";
const FINDINGS_START = "<!-- opencode-findings:start -->";
const FINDINGS_END = "<!-- opencode-findings:end -->";
const REPORT_MARKER = "<!-- opencode-report -->";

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

function stripFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```$/, "")
    .trim();
}

export function parseReport(markdown: string): ParsedReport {
  // The agent prints its running commentary too; only its final answer,
  // delimited by the report marker, is the report.
  const reportAt = markdown.lastIndexOf(REPORT_MARKER);
  const body =
    reportAt === -1 ? markdown : markdown.slice(reportAt + REPORT_MARKER.length);
  const start = body.lastIndexOf(FINDINGS_START);
  const end = start === -1 ? -1 : body.indexOf(FINDINGS_END, start);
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
  } catch {
    findings = [];
  }
  return { summary, findings };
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

async function postInline(
  repo: string,
  pr: string,
  commit: string,
  findings: Finding[],
  max: number
): Promise<{ posted: number; failed: number }> {
  let posted = 0;
  let failed = 0;
  for (const finding of findings.slice(0, max)) {
    const response = await api(`/repos/${repo}/pulls/${pr}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: `${INLINE_MARKER}\n**${finding.severity}** ${finding.body}`,
        commit_id: commit,
        path: finding.path,
        line: finding.line,
        side: "RIGHT",
      }),
    });
    if (response.ok) posted += 1;
    else failed += 1;
  }
  return { posted, failed };
}

async function main(): Promise<void> {
  const args = Bun.argv.slice(2);
  const countOnly = args[0] === "--count-only";
  const path = countOnly ? args[1] : args[args.indexOf("--report") + 1];
  if (!path) {
    console.error("usage: post-review.ts --report <file> | --count-only <file>");
    process.exit(2);
  }
  const report = parseReport(await Bun.file(path).text());
  if (countOnly) {
    console.log(report.findings.length);
    return;
  }

  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR;
  if (!repo || !pr) throw new Error("GITHUB_REPOSITORY and PR are required");
  const max = Number(process.env.MAX_INLINE ?? "30") || 30;

  const commit = await headSha(repo, pr);
  await minimizeEarlierInline(repo, pr);
  const { posted, failed } = await postInline(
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
  ]
    .filter(Boolean)
    .join(" · ");
  const body = [
    SUMMARY_MARKER,
    "## OpenCode review",
    "",
    report.summary || "_No summary produced._",
    "",
    meta ? `<sub>${meta}</sub>` : "",
  ]
    .filter((line, index, all) => line !== "" || all[index - 1] !== "")
    .join("\n");
  await upsertSummary(repo, pr, body.trimEnd());
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}