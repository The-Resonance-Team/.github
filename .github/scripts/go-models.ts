/** Go model eligibility, required subscription checks, and cost ranking. */
const GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";
const FETCH_TIMEOUT_MS = 15_000;
export type GoPolicy = "free" | "go-cheapest";

/**
 * Go's default workspace privacy allows Europe and the United States.
 * These families need Global, so an automatic pick must not choose them.
 * https://opencode.ai/docs/console/go/
 */
const GLOBAL_REGION_FAMILIES = ["deepseek", "longcat"] as const;

export interface GoModel {
  id?: string;
  type?: string;
  family?: string;
  release_date?: string;
  capabilities?: {
    tools?: { supported?: boolean };
    reasoning?: { effort?: string[] };
  };
  cost?: { text?: { input?: { price?: number }; output?: { price?: number } } };
  go?: {
    monthly_usage?: { go?: number } | null;
    training?: boolean;
    zdr?: boolean;
    limited_regions?: boolean;
  };
}

export interface GoModelList {
  data?: GoModel[];
}

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

function releaseTime(model: { release_date?: string }): number {
  const parsed = Date.parse(model.release_date ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

function needsGlobalRegion(family: string | undefined): boolean {
  const value = family ?? "";
  return GLOBAL_REGION_FAMILIES.some(
    (prefix) => value === prefix || value.startsWith(`${prefix}-`),
  );
}

function goInputPrice(model: GoModel): number {
  const price = model.cost?.text?.input?.price;
  return typeof price === "number" ? price : Number.POSITIVE_INFINITY;
}

function goAllowance(model: GoModel): number {
  const allowance = model.go?.monthly_usage?.go;
  return typeof allowance === "number" ? allowance : 0;
}

function supportsVariant(model: GoModel, variant: string | undefined): boolean {
  const effort = variant?.trim();
  if (!effort) {
    return true;
  }
  const values = model.capabilities?.reasoning?.effort;
  return !values || values.includes(effort);
}

/** Equal-token cost score: one million cold input plus one million output tokens. */
function totalGoPrice(model: GoModel): number {
  const input = model.cost?.text?.input?.price;
  const output = model.cost?.text?.output?.price;
  return typeof input === "number" &&
    Number.isFinite(input) &&
    input >= 0 &&
    typeof output === "number" &&
    Number.isFinite(output) &&
    output >= 0
    ? input + output
    : Number.POSITIVE_INFINITY;
}

/**
 * Rank eligible included Go models by cold-input plus output price.
 * Equal scores prefer zero retention and larger included allowance.
 * The explicitly requested legacy free policy retains its old ordering.
 */
export function selectGoModel(
  models: GoModel[],
  variant?: string,
  policy: GoPolicy = "go-cheapest",
): string | null {
  const candidates = models.filter((model) => {
    if (!model.id || model.type !== "chat") {
      return false;
    }
    if (model.capabilities?.tools?.supported !== true) {
      return false;
    }
    if (model.go?.training !== false || model.go.limited_regions !== false) {
      return false;
    }
    if (needsGlobalRegion(model.family)) {
      return false;
    }
    if (policy === "free" && goInputPrice(model) !== 0) {
      return false;
    }
    if (
      policy === "go-cheapest" &&
      (!Number.isFinite(totalGoPrice(model)) ||
        !Number.isFinite(goAllowance(model)) ||
        goAllowance(model) <= 0)
    ) {
      return false;
    }
    return supportsVariant(model, variant);
  });
  candidates.sort(
    (a, b) =>
      (policy === "go-cheapest" ? totalGoPrice(a) - totalGoPrice(b) : 0) ||
      Number(b.go?.zdr === true) - Number(a.go?.zdr === true) ||
      goAllowance(b) - goAllowance(a) ||
      releaseTime(b) - releaseTime(a) ||
      goInputPrice(a) - goInputPrice(b) ||
      (a.id ?? "").localeCompare(b.id ?? ""),
  );
  const id = candidates[0]?.id;
  return id ? `opencode-go/${id}` : null;
}

/**
 * True when the console key's workspace has an active Go subscription.
 * A key Go does not cover returns false so the free catalog pick still runs.
 * A probe that cannot answer throws with the HTTP status; callers that must
 * keep going use goSubscriptionActiveOrWarn instead.
 */
export async function goSubscriptionActive(
  apiKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  const response = await fetchImpl(GO_USAGE_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status === 200) {
    return true;
  }
  if (response.status === 403) {
    // A non-JSON 403 body must still report its status, not a parse error.
    const body = (await response.json().catch(() => undefined)) as
      { error?: { message?: string } } | undefined;
    if (body?.error?.message?.includes("OpenCode Go subscription required")) {
      return false;
    }
  }
  throw new Error(`Go usage probe failed: HTTP ${response.status}`);
}

/**
 * Go activity for routing only: a failed probe warns and counts as inactive
 * so the free catalog candidates are still returned. The Go path itself is
 * unchanged when the probe succeeds.
 */
export async function goSubscriptionActiveOrWarn(
  apiKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  try {
    return await goSubscriptionActive(apiKey, fetchImpl);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Go usage probe failed";
    console.error(`::warning::${message}; falling back to the free catalog`);
    return false;
  }
}

export async function fetchGoModels(
  fetchImpl: FetchLike = fetch,
): Promise<GoModel[]> {
  const response = await fetchImpl(GO_MODELS_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Go models fetch failed: HTTP ${response.status}`);
  }
  const list = (await response.json()) as GoModelList;
  return list.data ?? [];
}

/** Resolve a Go-only model; no entitlement, known prices, or allowance means failure. */
export async function requireGoModel(
  apiKey: string | undefined,
  override?: string,
  variant?: string,
  fetchImpl: FetchLike = fetch,
): Promise<GoModel> {
  if (!apiKey || !(await goSubscriptionActive(apiKey, fetchImpl))) {
    throw new Error(
      "go-cheapest requires an API key with an active Go subscription",
    );
  }
  const models = await fetchGoModels(fetchImpl);
  const eligible = override
    ? models.filter((model) => `opencode-go/${model.id}` === override)
    : models;
  const ref = selectGoModel(eligible, variant, "go-cheapest");
  const model = eligible.find((entry) => `opencode-go/${entry.id}` === ref);
  if (!model) {
    throw new Error("no eligible included Go model for go-cheapest policy");
  }
  return model;
}
