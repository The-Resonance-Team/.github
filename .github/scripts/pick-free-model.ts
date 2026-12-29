/**
 * Pick a tool-capable model and reasoning effort for PR review and CI fixes.
 * The v2 default requires Go and uses current prices, included allowance,
 * and workspace-safe eligibility. Explicit overrides must also qualify for Go.
 * The legacy free policy remains explicitly selectable. Candidate output is bounded and
 * escaped for $GITHUB_OUTPUT; model-output.ts owns that encoding.
 */

import { dedupeCandidates, formatPicks, type Candidate } from "./model-output";
import {
  fetchGoModels,
  requireGoModel,
  goSubscriptionActiveOrWarn,
  selectGoModel,
} from "./go-models";

const CATALOG_URL = "https://models.dev/api.json";

/** Providers the free pick may use, most preferred first. */
const PROVIDER_ORDER = ["opencode-go", "opencode"] as const;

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

function modelEfforts(model: CatalogModel): string[] | undefined {
  return model.reasoning_options?.find((o) => o.type === "effort")?.values;
}

/**
 * Every eligible free model, best first: active before beta, opencode-go
 * before opencode, newest release first, then id. Duplicate references (a
 * catalog key and another model's id can collide) are kept once.
 */
function rankedFreeModels(
  catalog: Catalog,
): { ref: string; model: CatalogModel }[] {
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
      a.ref.localeCompare(b.ref),
  );
  const seen = new Set<string>();
  return candidates.filter(({ ref }) => {
    if (seen.has(ref)) {
      return false;
    }
    seen.add(ref);
    return true;
  });
}

/** Ordered free model references; the first one is the default pick. */
export function selectFreeModels(catalog: Catalog): string[] {
  return rankedFreeModels(catalog).map(({ ref }) => ref);
}

/** Newest active free tool-capable model of the two OpenCode providers. */
export function selectFreeModel(catalog: Catalog): string | null {
  return selectFreeModels(catalog)[0] ?? null;
}

/** Free models with the variant each one supports at this diff size. */
export function freeCandidates(
  catalog: Catalog,
  diffLines: number,
  overrideVariant?: string,
): Candidate[] {
  return rankedFreeModels(catalog).map(({ ref, model }) => ({
    ref,
    variant: selectVariant(modelEfforts(model), diffLines, overrideVariant),
  }));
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
  override?: string,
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
  return model ? modelEfforts(model) : undefined;
}

/** OPENCODE_MODEL when set, otherwise the automatic free pick. */
export function pickModel(catalog: Catalog, override?: string): string | null {
  const explicit = override?.trim();
  return explicit || selectFreeModel(catalog);
}

async function readJson<T>(url: string, fetchImpl: typeof fetch): Promise<T> {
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

  try {
    const policy = process.env.OPENCODE_MODEL_POLICY?.trim() || "go-cheapest";
    if (policy !== "free" && policy !== "go-cheapest") {
      throw new Error("model-policy must be free or go-cheapest");
    }
    const apiKey = process.env.OPENCODE_API_KEY?.trim();
    let candidates: Candidate[];
    if (policy === "go-cheapest") {
      const entry = await requireGoModel(
        apiKey,
        overrideModel,
        overrideVariant,
      );
      candidates = [
        {
          ref: `opencode-go/${entry.id}`,
          variant: selectVariant(
            entry.capabilities?.reasoning?.effort,
            diffLines,
            overrideVariant,
          ),
        },
      ];
    } else if (overrideModel) {
      const catalog = await readJson<Catalog>(CATALOG_URL, fetch).catch(
        () => undefined,
      );
      const efforts = catalog
        ? catalogEfforts(catalog, overrideModel)
        : undefined;
      candidates = [
        {
          ref: overrideModel,
          variant: selectVariant(efforts, diffLines, overrideVariant),
        },
      ];
    } else if (apiKey && (await goSubscriptionActiveOrWarn(apiKey))) {
      const models = await fetchGoModels();
      const goModel = selectGoModel(models, overrideVariant, "free");
      const goEntry = goModel
        ? models.find((m) => goModel === `opencode-go/${m.id}`)
        : undefined;
      const catalog = await readJson<Catalog>(CATALOG_URL, fetch).catch(
        () => undefined,
      );
      candidates = dedupeCandidates([
        ...(goModel
          ? [
              {
                ref: goModel,
                variant: selectVariant(
                  goEntry?.capabilities?.reasoning?.effort,
                  diffLines,
                  overrideVariant,
                ),
              },
            ]
          : []),
        ...(catalog ? freeCandidates(catalog, diffLines, overrideVariant) : []),
      ]);
      if (candidates.length === 0) {
        console.error(`::error::no eligible model for ${policy} policy`);
        process.exit(1);
      }
    } else {
      const catalog = await readJson<Catalog>(CATALOG_URL, fetch);
      candidates = freeCandidates(catalog, diffLines, overrideVariant);
      if (candidates.length === 0) {
        console.error(
          "::error::no free tool-capable model on opencode-go/opencode",
        );
        process.exit(1);
      }
    }
    process.stdout.write(formatPicks(candidates));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "model pick failed";
    console.error(`::error::${message}`);
    process.exit(1);
  }
}
