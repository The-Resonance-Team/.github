import { expect, test } from "bun:test";
import {
  requireGoModel,
  selectGoModel,
  type GoModel,
} from "../scripts/go-models";

function priced(id: string, input: number, output: number): GoModel {
  return {
    id,
    type: "chat",
    family: "hy-flash",
    capabilities: { tools: { supported: true } },
    cost: { text: { input: { price: input }, output: { price: output } } },
    go: {
      training: false,
      limited_regions: false,
      zdr: true,
      monthly_usage: { go: 100 },
    },
  };
}

const policy = "go-cheapest";

test("the Go cost policy selects HY4.1 Flash instead of a zero-price promotion", () => {
  const promotion = priced("beam-contributor", 0, 0);
  promotion.go = { training: true, limited_regions: true, monthly_usage: null };
  expect(
    selectGoModel(
      [
        promotion,
        priced("mimo-v2.6-flash", 0.14, 0.28),
        priced("hy4-flash", 0.07, 0.281),
        priced("qwen3.8-flash", 0.15, 0.47),
      ],
      undefined,
      policy,
    ),
  ).toBe("opencode-go/hy4-flash");
});

test("the cost score includes output, not only the input price", () => {
  expect(
    selectGoModel(
      [priced("cheap-input", 0.01, 3), priced("balanced", 0.07, 0.281)],
      undefined,
      policy,
    ),
  ).toBe("opencode-go/balanced");
});

test("unknown, negative, or non-finite prices fail closed", () => {
  const missing = priced("missing-output", 0.01, 0.01);
  delete missing.cost?.text?.output;
  expect(
    selectGoModel(
      [
        missing,
        priced("negative", -1, 0.01),
        priced("infinite", Infinity, 0.01),
        priced("not-a-number", 0.01, NaN),
      ],
      undefined,
      policy,
    ),
  ).toBeNull();
});

test("a model must have included Go allowance, not only an advertised price", () => {
  const missing = priced("no-allowance", 0, 0);
  missing.go = { training: false, limited_regions: false, monthly_usage: null };
  const empty = priced("zero-allowance", 0, 0);
  empty.go = {
    training: false,
    limited_regions: false,
    monthly_usage: { go: 0 },
  };
  expect(selectGoModel([missing, empty], undefined, policy)).toBeNull();
});

test("the Go cost policy preserves tool, privacy, region, and effort checks", () => {
  const training = priced("training", 0.01, 0.01);
  training.go = {
    training: true,
    limited_regions: false,
    monthly_usage: { go: 100 },
  };
  const region = priced("region", 0.01, 0.01);
  region.go = {
    training: false,
    limited_regions: true,
    monthly_usage: { go: 100 },
  };
  const global = priced("global", 0.01, 0.01);
  global.family = "deepseek-flash";
  const toolless = priced("toolless", 0.01, 0.01);
  toolless.capabilities = { tools: { supported: false } };
  const effort = priced("effort", 0.01, 0.01);
  effort.capabilities = {
    tools: { supported: true },
    reasoning: { effort: ["low"] },
  };
  expect(
    selectGoModel([training, region, global, toolless, effort], "high", policy),
  ).toBeNull();
});

test("only the explicit legacy free policy rejects an included paid Go model", () => {
  expect(
    selectGoModel([priced("hy4-flash", 0.07, 0.281)], undefined, "free"),
  ).toBeNull();
  expect(selectGoModel([priced("hy4-flash", 0.07, 0.281)])).toBe(
    "opencode-go/hy4-flash",
  );
});

test("Go cost selection is the shared caller default wired to the picker", async () => {
  const action = await Bun.file(
    `${import.meta.dir}/../actions/opencode-review/action.yml`,
  ).text();
  const workflow = await Bun.file(
    `${import.meta.dir}/../workflows/ai-review.yml`,
  ).text();
  expect(action).toContain("MODEL_POLICY: ${{ inputs.model-policy }}");
  expect(action).toContain('OPENCODE_MODEL_POLICY="$MODEL_POLICY"');
  expect(workflow).toContain("model-policy: ${{ inputs.model-policy }}");
  expect(action).toMatch(/model-policy:[\s\S]*?default: go-cheapest/);
  expect(workflow).toMatch(/model-policy:[\s\S]*?default: go-cheapest/);
});

test("Go is required before automatic or explicit model selection", async () => {
  const unused = async () => {
    throw new Error("must not fetch without a key");
  };
  await expect(
    requireGoModel(undefined, undefined, undefined, unused),
  ).rejects.toThrow("active Go subscription");
  const noGo = async () =>
    new Response(
      JSON.stringify({
        error: { message: "OpenCode Go subscription required." },
      }),
      { status: 403 },
    );
  await expect(
    requireGoModel("key", undefined, undefined, noGo),
  ).rejects.toThrow("active Go subscription");
  await expect(
    requireGoModel("key", "opencode-go/hy4-flash", undefined, noGo),
  ).rejects.toThrow("active Go subscription");
});

test("the strict Go path never falls back to Console promotions", async () => {
  const fetchModels = async (url: string) =>
    Response.json(
      url.endsWith("/usage")
        ? { usage: {} }
        : { data: [priced("hy4-flash", 0.07, 0.281)] },
    );
  const selected = await requireGoModel(
    "key",
    undefined,
    undefined,
    fetchModels,
  );
  expect(selected.id).toBe("hy4-flash");
  await expect(
    requireGoModel("key", "opencode/big-pickle", undefined, fetchModels),
  ).rejects.toThrow("no eligible included Go model");
});

test("shared review failures are not hidden and scope precedes model execution", async () => {
  const workflow = await Bun.file(
    `${import.meta.dir}/../workflows/ai-review.yml`,
  ).text();
  const composite = await Bun.file(
    `${import.meta.dir}/../actions/opencode-review/action.yml`,
  ).text();
  const patch = await Bun.file(
    `${import.meta.dir}/../workflows/ai-review-patch.yml`,
  ).text();
  const picker = await Bun.file(
    `${import.meta.dir}/../scripts/pick-free-model.ts`,
  ).text();
  expect(workflow).not.toContain("continue-on-error: true");
  for (const body of [workflow, composite, patch]) {
    expect(body).toMatch(/model-policy:[\s\S]*?default: go-cheapest/);
  }
  expect(picker).toContain('|| "go-cheapest"');
  expect(workflow.indexOf("name: Check review scope")).toBeLessThan(
    workflow.indexOf("name: Check out the base branch"),
  );
  expect(workflow).toContain("steps.scope.outputs.run == 'true'");
  expect(workflow).toContain("github.event_name != 'pull_request'");
});
