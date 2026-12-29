import { expect, test } from "bun:test";
import { primaryCandidates, type Catalog } from "../scripts/pick-free-model";
import { formatPicks } from "../scripts/model-output";

const entry = (date: string) => ({
  tool_call: true,
  release_date: date,
  cost: { input: 0, output: 0 },
});

test("ordinary OpenCode free models run before any Go candidate", () => {
  const catalog: Catalog = {
    opencode: {
      models: {
        "big-pickle": entry("2025-10-17"),
        "new-free": entry("2026-12-01"),
      },
    },
    "opencode-go": { models: { "beam-contributor": entry("2026-12-02") } },
  };
  expect(primaryCandidates(catalog, 100).map((model) => model.ref)).toEqual([
    "opencode/new-free",
    "opencode/big-pickle",
  ]);
});

test("free requires known zero input AND output prices in every advertised tier", () => {
  const catalog: Catalog = {
    opencode: {
      models: {
        safe: entry("2026-01-01"),
        "paid-output": {
          ...entry("2026-12-01"),
          cost: { input: 0, output: 1 },
        },
        unknown: { ...entry("2026-12-01"), cost: { input: 0 } },
        tiered: {
          ...entry("2026-12-01"),
          cost: [
            { input: 0, output: 0 },
            { input: 1, output: 0 },
          ],
        },
      },
    },
  };
  expect(primaryCandidates(catalog, 0).map((model) => model.ref)).toEqual([
    "opencode/safe",
  ]);
});

test("the oldest free candidate is not silently cut off before Go fallback", () => {
  const candidates = Array.from({ length: 15 }, (_, index) => ({
    ref: `opencode/free-${index}`,
  }));
  expect(formatPicks(candidates)).toContain("opencode/free-14");
});

test("a Go override cannot skip the ordinary free stage", () => {
  const catalog = { opencode: { models: { safe: entry("2026-01-01") } } };
  expect(
    primaryCandidates(catalog, 0, "opencode-go/hy4-flash").map(
      (model) => model.ref,
    ),
  ).toEqual(["opencode/safe"]);
  expect(primaryCandidates(catalog, 0, "opencode/safe")[0]?.ref).toBe(
    "opencode/safe",
  );
});

test("an empty free catalog is a valid plan, but a paid ordinary override fails closed", () => {
  expect(primaryCandidates({}, 0)).toEqual([]);
  expect(() => primaryCandidates({}, 0, "opencode/paid")).toThrow();
});
