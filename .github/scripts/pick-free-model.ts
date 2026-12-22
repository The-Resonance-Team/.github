/**
 * Pick the model and reasoning variant for OpenCode agents (PR review, CI fix).
 *
 * A console key whose workspace has OpenCode Go active is refused on the
 * free `opencode/*` models. When that key is present, the picker asks the
 * Go usage endpoint and, if Go is active, selects a Go chat model. Otherwise
 * the OpenCode catalog (models.dev) stays the source of truth: a model is
 * free when its input price is zero. `opencode-go` free models are preferred
 * over `opencode` ones because the latter draw on the shared free quota.
 * Only models
 * that declare tool calling qualify: the agent needs the edit and shell tools.
 *
 * OPENCODE_MODEL / OPENCODE_VARIANT override the pick, and OPENCODE_DIFF_LINES
 * sizes the variant. Prints `model=provider/model` and `variant=<effort>` on
 * stdout so the workflow can append them to $GITHUB_OUTPUT.
 */

const CATALOG_URL = "https://models.dev/api.json";
const GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";

/** Providers the free pick may use, most preferred first. */
const PROVIDER_ORDER = ["opencode-go", "opencode"] as const;

/**
 * Go's default workspace privacy allows Europe and the United States.
 * These families need Global, so an automatic pick must not choose them.
 * https://opencode.ai/docs/console/go/
 */
const GLOBAL_REGION_FAMILIES = ["deepseek", "longcat"] as const;

const ACTIVE = 0;
const BETA = 1;
const UNUSABLE = 2;
const FETCH_TIMEOUT_MS = 15_000;

export interface CatalogModel {
  id?: string;
  name?: string;
  release_date?: string;
  status?: string;
  tool_call?: boolean;
  /** Reasoning effort ladder the model exposes (models.dev). */
  reasoning_options?: { type?: string; values?: string[] }[];
  /** models.dev stores one cost object; SDK catalogs store tiers in an array. */
  cost?: { input?: number } | ({ input?: number } | undefined)[];
}

export interface CatalogProvider {
  models?: Record<string, CatalogModel>;
}

export type Catalog = Record<string, CatalogProvider>;

export interface GoModel {
  id?: string;
  type?: string;
  family?: string;
  release_date?: string;
  capabilities?: {
    tools?: { supported?: boolean };
    reasoning?: { effort?: string[] };
  };
  cost?: { text?: { input?: { price?: number } } };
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
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<Response>;

function providerRank(providerID: string): number {
  const index = (PROVIDER_ORDER as readonly string[]).indexOf(providerID);
  return index === -1 ? PROVIDER_ORDER.length : index;
}

/** Unknown prices are treated as paid, never as free. */
function inputCost(model: CatalogModel): number {
  const cost = Array.isArray(model.cost) ? model.cost[0] : model.cost;
  const input = cost?.input;
  return typeof input === "number" ? input : Number.POSITIVE_INFINITY;
}

/** Active beats beta; alpha, deprecated and unknown statuses never qualify. */
function statusRank(model: CatalogModel): number {
  switch (model.status ?? "active") {
    case "active": {
      return ACTIVE;
    }
    case "beta": {
      return BETA;
    }
    default: {
      return UNUSABLE;
    }
  }
}

function releaseTime(model: { release_date?: string }): number {
  const parsed = Date.parse(model.release_date ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

function needsGlobalRegion(family: string | undefined): boolean {
  const value = family ?? "";
  return GLOBAL_REGION_FAMILIES.some(
    (prefix) => value === prefix || value.startsWith(`${prefix}-`)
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

/** Newest active free tool-capable model of the two OpenCode providers. */
export function selectFreeModel(catalog: Catalog): string | null {
  const candidates: { ref: string; model: CatalogModel }[] = [];
  for (const [providerID, provider] of Object.entries(catalog)) {
    if (providerRank(providerID) === PROVIDER_ORDER.length) {
      continue;
    }
    for (const [modelID, model] of Object.entries(provider.models ?? {})) {
      if (model.tool_call !== true) {
        continue;
      }
      if (inputCost(model) !== 0) {
        continue;
      }
      if (statusRank(model) === UNUSABLE) {
        continue;
      }
      candidates.push({
        ref: `${providerID}/${model.id ?? modelID}`,
        model,
      });
    }
  }
  candidates.sort(
    (a, b) =>
      statusRank(a.model) - statusRank(b.model) ||
      providerRank(a.ref.split("/")[0] ?? "") -
        providerRank(b.ref.split("/")[0] ?? "") ||
      releaseTime(b.model) - releaseTime(a.model) ||
      a.ref.localeCompare(b.ref)
  );
  return candidates[0]?.ref ?? null;
}

/**
 * A Go model the default workspace privacy can call, preferring zero data
 * retention and then the largest included Go allowance so CI reviews do not
 * exhaust the plan on the newest expensive model.
 */
export function selectGoModel(
  models: GoModel[],
  variant?: string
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
    // Zero-price only: a Go subscription still bills paid models, and the
    // review must never spend outside the free allowance.
    if (goInputPrice(model) !== 0) {
      return false;
    }
    return supportsVariant(model, variant);
  });
  candidates.sort(
    (a, b) =>
      Number(b.go?.zdr === true) - Number(a.go?.zdr === true) ||
      goAllowance(b) - goAllowance(a) ||
      releaseTime(b) - releaseTime(a) ||
      goInputPrice(a) - goInputPrice(b) ||
      (a.id ?? "").localeCompare(b.id ?? "")
  );
  const id = candidates[0]?.id;
  return id ? `opencode-go/${id}` : null;
}

/** Canonical effort ladder, weakest first; unknown values sort last. */
const EFFORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max"] as const;

function effortRank(value: string): number {
  const index = (EFFORT_ORDER as readonly string[]).indexOf(value);
  return index === -1 ? EFFORT_ORDER.length : index;
}

/** Variant rank requested by diff size: bigger change, deeper reasoning. */
export function variantRank(diffLines: number): number {
  if (diffLines <= 100) return 1;
  if (diffLines <= 500) return 2;
  if (diffLines <= 1500) return 3;
  if (diffLines <= 3000) return 4;
  return 5;
}

/**
 * Pick the reasoning effort: an explicit override wins, otherwise the
 * diff-size rank clamped to the efforts this model actually supports.
 */
export function selectVariant(
  efforts: string[] | undefined,
  diffLines: number,
  override?: string
): string | undefined {
  const explicit = override?.trim();
  if (explicit) return explicit;
  if (!efforts?.length) return undefined;
  const ladder = [...efforts].sort((a, b) => effortRank(a) - effortRank(b));
  return ladder[Math.min(variantRank(diffLines), ladder.length - 1)];
}

/** Effort values a catalog model advertises, if any. */
function catalogEfforts(catalog: Catalog, ref: string): string[] | undefined {
  const [providerID, ...rest] = ref.split("/");
  const model = catalog[providerID ?? ""]?.models?.[rest.join("/")];
  return model?.reasoning_options?.find((o) => o.type === "effort")?.values;
}

/** OPENCODE_MODEL when set, otherwise the automatic free pick. */
export function pickModel(catalog: Catalog, override?: string): string | null {
  const explicit = override?.trim();
  return explicit || selectFreeModel(catalog);
}

/**
 * True when the console key's workspace has an active Go subscription.
 * A key Go does not cover returns false so the free catalog pick still runs.
 */
export async function goSubscriptionActive(
  apiKey: string,
  fetchImpl: FetchLike = fetch
): Promise<boolean> {
  const response = await fetchImpl(GO_USAGE_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status === 200) {
    return true;
  }
  if (response.status === 403) {
    const body = (await response.json()) as {
      error?: { message?: string };
    };
    if (body.error?.message?.includes("OpenCode Go subscription required")) {
      return false;
    }
  }
  throw new Error(`Go usage probe failed: HTTP ${response.status}`);
}

async function readJson<T>(url: string, fetchImpl: FetchLike): Promise<T> {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`fetch failed: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

if (import.meta.main) {
  const overrideModel = process.env.OPENCODE_MODEL?.trim();
  const overrideVariant = process.env.OPENCODE_VARIANT?.trim();
  const rawLines = Number(process.env.OPENCODE_DIFF_LINES ?? "0");
  const diffLines = Number.isFinite(rawLines) ? rawLines : 0;

  const write = (model: string, variant?: string) => {
    process.stdout.write(`model=${model}\n`);
    if (variant) process.stdout.write(`variant=${variant}\n`);
  };

  try {
    const apiKey = process.env.OPENCODE_API_KEY?.trim();
    if (overrideModel) {
      const catalog = await readJson<Catalog>(CATALOG_URL, fetch).catch(
        () => undefined
      );
      const efforts = catalog ? catalogEfforts(catalog, overrideModel) : undefined;
      write(overrideModel, selectVariant(efforts, diffLines, overrideVariant));
    } else if (apiKey && (await goSubscriptionActive(apiKey))) {
      const list = await readJson<GoModelList>(GO_MODELS_URL, fetch);
      const model = selectGoModel(list.data ?? []);
      if (model) {
        const entry = (list.data ?? []).find((m) => model === `opencode-go/${m.id}`);
        write(
          model,
          selectVariant(entry?.capabilities?.reasoning?.effort, diffLines, overrideVariant)
        );
      } else {
        // Go is active but every Go model is paid: never spend, keep the
        // free catalog pick (preferring opencode-go) and let it fail loudly
        // if the CLI refuses a free model.
        const catalog = await readJson<Catalog>(CATALOG_URL, fetch);
        const free = pickModel(catalog);
        if (!free) {
          console.error("::error::no free model available (Go active, no zero-price Go model)");
          process.exit(1);
        }
        write(free, selectVariant(catalogEfforts(catalog, free), diffLines, overrideVariant));
      }
    } else {
      const catalog = await readJson<Catalog>(CATALOG_URL, fetch);
      const model = pickModel(catalog);
      if (!model) {
        console.error("::error::no free tool-capable model on opencode-go/opencode");
        process.exit(1);
      }
      write(model, selectVariant(catalogEfforts(catalog, model), diffLines, overrideVariant));
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "model pick failed";
    console.error(`::error::${message}`);
    process.exit(1);
  }
}
