import { formatPicks } from "../scripts/model-output";
import {
  goSubscriptionActive,
  goSubscriptionActiveOrWarn,
  selectGoModel,
  type GoModel,
} from "../scripts/go-models";
import { expect, spyOn, test } from "bun:test";

import {
  freeCandidates,
  pickModel,
  selectFreeModel,
  selectFreeModels,
  selectVariant,
  type Catalog,
  type CatalogModel,
} from "../scripts/pick-free-model";

function model(over: Partial<CatalogModel> = {}): CatalogModel {
  return { tool_call: true, cost: { input: 0 }, ...over };
}

function catalog(
  models: Record<string, CatalogModel>,
  providerID = "opencode",
): Catalog {
  return { [providerID]: { models } };
}

test("the newest active free tool model wins", () => {
  expect(
    selectFreeModel(
      catalog({
        "older-free": model({ release_date: "2026-01-01" }),
        "newer-free": model({ release_date: "2026-06-01" }),
      }),
    ),
  ).toBe("opencode/newer-free");
});

test("active beats a newer beta", () => {
  expect(
    selectFreeModel(
      catalog({
        active: model({ release_date: "2026-01-01" }),
        beta: model({ release_date: "2026-06-01", status: "beta" }),
      }),
    ),
  ).toBe("opencode/active");
});

test("opencode-go wins a tie over opencode", () => {
  const entry = model({ release_date: "2026-06-01" });
  expect(
    selectFreeModel({
      "opencode-go": { models: { same: entry } },
      opencode: { models: { same: entry } },
    }),
  ).toBe("opencode-go/same");
});

test("opencode-go wins even when an opencode model is newer", () => {
  expect(
    selectFreeModel({
      "opencode-go": {
        models: { older: model({ release_date: "2026-01-01" }) },
      },
      opencode: { models: { newer: model({ release_date: "2026-06-01" }) } },
    }),
  ).toBe("opencode-go/older");
});

test("variant follows the diff-size ladder and clamps to the model", () => {
  const ladder = ["none", "low", "medium", "high", "xhigh"];
  expect(selectVariant(ladder, 50)).toBe("low");
  expect(selectVariant(ladder, 200)).toBe("medium");
  expect(selectVariant(ladder, 1000)).toBe("high");
  expect(selectVariant(ladder, 2000)).toBe("xhigh");
  expect(selectVariant(ladder, 5000)).toBe("xhigh");
  expect(selectVariant(["low", "high"], 5000)).toBe("high");
  expect(selectVariant(undefined, 5000)).toBeUndefined();
  expect(selectVariant(ladder, 5000, "medium")).toBe("medium");
  expect(selectVariant(ladder, 5000, "max")).toBe("xhigh");
  expect(selectVariant(undefined, 5000, "max")).toBeUndefined();
  expect(selectVariant(["low"], 5000, "max")).toBe("low");
});

test("paid, unpriced, alpha, deprecated and non-tool models never qualify", () => {
  expect(
    selectFreeModel(
      catalog({
        paid: model({ cost: { input: 1 } }),
        unpriced: model({ cost: undefined }),
        alpha: model({ status: "alpha" }),
        deprecated: model({ status: "deprecated" }),
        "no-tools": model({ tool_call: false }),
        "unknown-tools": model({ tool_call: undefined }),
      }),
    ),
  ).toBeNull();
});

test("other providers are ignored", () => {
  expect(selectFreeModel(catalog({ free: model() }, "some-other"))).toBeNull();
});

test("an SDK-style cost tier list is read", () => {
  expect(
    selectFreeModel(catalog({ tiered: model({ cost: [{ input: 0 }] }) })),
  ).toBe("opencode/tiered");
});

test("the model id field wins over the catalog key", () => {
  expect(selectFreeModel(catalog({ key: model({ id: "canonical-id" }) }))).toBe(
    "opencode/canonical-id",
  );
});

test("OPENCODE_MODEL overrides the automatic pick", () => {
  expect(pickModel(catalog({ free: model() }), "custom/model")).toBe(
    "custom/model",
  );
});

test("a blank override falls back to the automatic pick", () => {
  expect(pickModel(catalog({ free: model() }), "  ")).toBe("opencode/free");
});

test("the candidate list is ordered opencode-go first, newest first, paid excluded", () => {
  expect(
    selectFreeModels({
      opencode: {
        models: {
          "new-paid": model({ cost: { input: 1 }, release_date: "2026-12-31" }),
          "old-free": model({ release_date: "2026-01-01" }),
          "new-free": model({ release_date: "2026-06-01" }),
        },
      },
      "opencode-go": {
        models: {
          "go-old": model({ release_date: "2026-01-01" }),
          "go-new": model({ release_date: "2026-03-01" }),
        },
      },
    }),
  ).toEqual([
    "opencode-go/go-new",
    "opencode-go/go-old",
    "opencode/new-free",
    "opencode/old-free",
  ]);
});

test("active candidates come before beta ones", () => {
  expect(
    selectFreeModels({
      "opencode-go": {
        models: {
          beta: model({ status: "beta", release_date: "2026-06-01" }),
          active: model({ release_date: "2026-01-01" }),
        },
      },
    }),
  ).toEqual(["opencode-go/active", "opencode-go/beta"]);
});

test("duplicate references are listed once", () => {
  expect(
    selectFreeModels(
      catalog({
        key: model({ id: "same", release_date: "2026-06-01" }),
        same: model({ release_date: "2026-01-01" }),
      }),
    ),
  ).toEqual(["opencode/same"]);
});

test("every candidate gets the variant from its own effort ladder", () => {
  expect(
    freeCandidates(
      catalog(
        {
          wide: model({
            release_date: "2026-06-01",
            reasoning_options: [
              {
                type: "effort",
                values: ["none", "low", "medium", "high", "xhigh"],
              },
            ],
          }),
          narrow: model({
            release_date: "2026-01-01",
            reasoning_options: [{ type: "effort", values: ["low"] }],
          }),
          plain: model({ release_date: "2025-01-01" }),
        },
        "opencode-go",
      ),
      1000,
    ),
  ).toEqual([
    { ref: "opencode-go/wide", variant: "high" },
    { ref: "opencode-go/narrow", variant: "low" },
    { ref: "opencode-go/plain", variant: undefined },
  ]);
});

test("the pick output keeps model/variant first and escapes the candidate list", () => {
  expect(
    formatPicks([
      { ref: "opencode-go/a", variant: "medium" },
      { ref: "opencode/b" },
    ]),
  ).toBe(
    "model=opencode-go/a\nvariant=medium\ncandidates=opencode-go/a#medium%0Aopencode/b\n",
  );
});

test("the candidate list includes every eligible free model", () => {
  const out = formatPicks(
    Array.from({ length: 15 }, (_, index) => ({ ref: `opencode/m${index}` })),
  );
  const list = out.split("candidates=")[1]?.trim().split("%0A") ?? [];
  expect(list).toHaveLength(15);
  expect(out).toContain("opencode/m14");
});

function goModel(over: Partial<GoModel> = {}): GoModel {
  return {
    id: "safe",
    type: "chat",
    family: "glm",
    release_date: "2026-06-01",
    capabilities: {
      tools: { supported: true },
      reasoning: { effort: ["low", "high", "max"] },
    },
    cost: { text: { input: { price: 0 } } },
    go: {
      monthly_usage: { go: 20 },
      training: false,
      zdr: true,
      limited_regions: false,
    },
    ...over,
  };
}

test("a Go pick prefers zero retention and the larger included allowance", () => {
  expect(
    selectGoModel(
      [
        goModel({
          id: "retained",
          go: {
            monthly_usage: { go: 200 },
            training: false,
            zdr: false,
            limited_regions: false,
          },
        }),
        goModel({
          id: "small-allowance",
          go: {
            monthly_usage: { go: 20 },
            training: false,
            zdr: true,
            limited_regions: false,
          },
        }),
        goModel({
          id: "large-allowance",
          release_date: "2026-01-01",
          go: {
            monthly_usage: { go: 80 },
            training: false,
            zdr: true,
            limited_regions: false,
          },
        }),
      ],
      "high",
      "free",
    ),
  ).toBe("opencode-go/large-allowance");
});

test("training, region-limited, Global-only, and toolless Go models never qualify", () => {
  expect(
    selectGoModel(
      [
        goModel({
          id: "trains",
          go: {
            monthly_usage: { go: 200 },
            training: true,
            zdr: false,
            limited_regions: false,
          },
        }),
        goModel({
          id: "limited",
          go: {
            monthly_usage: { go: 200 },
            training: false,
            zdr: true,
            limited_regions: true,
          },
        }),
        goModel({ id: "deepseek", family: "deepseek-flash" }),
        goModel({ id: "longcat", family: "longcat" }),
        goModel({
          id: "decision",
          type: "decision",
        }),
        goModel({
          id: "no-tools",
          capabilities: { tools: { supported: false } },
        }),
        goModel({
          id: "no-high",
          capabilities: {
            tools: { supported: true },
            reasoning: { effort: ["low"] },
          },
        }),
      ],
      "high",
      "free",
    ),
  ).toBeNull();
});

test("a Go usage probe treats an active subscription and a missing one differently", async () => {
  const active = await goSubscriptionActive("key", async () =>
    Response.json({ usage: {} }),
  );
  expect(active).toBe(true);

  const missing = await goSubscriptionActive(
    "key",
    async () =>
      new Response(
        JSON.stringify({
          error: { message: "OpenCode Go subscription required." },
        }),
        { status: 403 },
      ),
  );
  expect(missing).toBe(false);
});

test("a Go usage probe fails closed on an unauthorized key", async () => {
  await expect(
    goSubscriptionActive(
      "key",
      async () => new Response("{}", { status: 401 }),
    ),
  ).rejects.toThrow("HTTP 401");
});

test("a failed Go probe warns and falls back to the free catalog", async () => {
  const messages: string[] = [];
  const spy = spyOn(console, "error").mockImplementation(
    (...args: unknown[]) => {
      messages.push(args.map(String).join(" "));
    },
  );
  try {
    expect(
      await goSubscriptionActiveOrWarn(
        "key",
        async () => new Response("{}", { status: 500 }),
      ),
    ).toBe(false);
    expect(
      await goSubscriptionActiveOrWarn("key", async () => Response.json({})),
    ).toBe(true);
  } finally {
    spy.mockRestore();
  }
  expect(messages.join("\n")).toContain("HTTP 500");
});

test("a 403 without the Go subscription message still reports its status", async () => {
  await expect(
    goSubscriptionActive(
      "key",
      async () => new Response("forbidden", { status: 403 }),
    ),
  ).rejects.toThrow("HTTP 403");
});

test("a paid Go model is never picked, only a zero-price one", () => {
  const base: GoModel = {
    id: "paid",
    type: "chat",
    capabilities: { tools: { supported: true } },
    go: { training: false, limited_regions: false },
    cost: { text: { input: { price: 1 } } },
  };
  expect(selectGoModel([base], undefined, "free")).toBeNull();
  expect(
    selectGoModel(
      [base, { ...base, id: "free", cost: { text: { input: { price: 0 } } } }],
      undefined,
      "free",
    ),
  ).toBe("opencode-go/free");
});
