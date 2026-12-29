/** Upper bound on the candidate list handed to the action. */
export const MAX_CANDIDATES = 10;

/** One model the action may run, with the effort picked for it. */
export interface Candidate {
  ref: string;
  variant?: string;
}

/** Drop repeated refs, keeping the first (best-ranked) occurrence. */
export function dedupeCandidates(candidates: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return candidates.filter(({ ref }) => {
    if (seen.has(ref)) {
      return false;
    }
    seen.add(ref);
    return true;
  });
}

/**
 * Render the $GITHUB_OUTPUT block: the first candidate stays in the old
 * `model`/`variant` fields, and every candidate also goes into the
 * %0A-escaped `candidates` list (newlines cannot travel in a single output).
 */
export function formatPicks(
  candidates: Candidate[],
  limit = MAX_CANDIDATES,
): string {
  const capped = candidates.slice(0, limit);
  const first = capped[0];
  if (!first) {
    return "";
  }
  const lines = [`model=${first.ref}`];
  if (first.variant) {
    lines.push(`variant=${first.variant}`);
  }
  lines.push(
    `candidates=${capped
      .map((c) => (c.variant ? `${c.ref}#${c.variant}` : c.ref))
      .join("%0A")}`,
  );
  return `${lines.join("\n")}\n`;
}
