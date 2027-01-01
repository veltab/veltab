import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UsageSummary } from "../src/adapter";
import {
  BATCH_BASE_MAX_LENGTH,
  BATCH_MAX_QUANTITY,
  NAME_MAX_LENGTH,
  batchBaseFits,
  batchName,
  batchNameRange,
  batchNames,
  batchStopReason,
  clampQuantity,
  createdProfileId,
  effectiveMaxQuantity,
  isPlanLimitError,
  parseQuantity,
  remainingProfileQuota,
  runCreateBatch,
} from "../src/batch-create";
import { LOCALES, messages } from "../src/i18n/index";

const src = (name: string) =>
  readFileSync(join(import.meta.dir, "..", "src", name), "utf8");

/** The cloud's create refusal past the plan's browsers, as HttpApiError carries it. */
function planLimitError(): Error {
  return Object.assign(
    new Error("The Free plan includes 2 browsers. Upgrade to add more."),
    { reason: "PROFILE_LIMIT_EXCEEDED", metadata: { plan: "free", limit: "2" } },
  );
}

function usage(summary: Partial<UsageSummary>): UsageSummary {
  return { profileCount: 0, runningCount: 0, activeHours: 0, ...summary };
}

/** A create stand-in: records every call, refuses named items, shapes its result. */
function fakeCreate(options: {
  refused?: Record<string, unknown>;
  result?: (name: string) => unknown;
}) {
  const calls: { name: string; startImmediately: boolean }[] = [];
  const create = async (name: string, startImmediately: boolean) => {
    calls.push({ name, startImmediately });
    if (options.refused && name in options.refused) throw options.refused[name];
    return options.result ? options.result(name) : { profile: { id: `prf_${name}` } };
  };
  return { calls, create };
}

const names = (calls: { name: string }[]) => calls.map((call) => call.name);

describe("batch names", () => {
  test("positions are always two digits", () => {
    expect(batchName("us-shop", 1)).toBe("us-shop-01");
    expect(batchName("us-shop", 9)).toBe("us-shop-09");
    expect(batchName("us-shop", 10)).toBe("us-shop-10");
    expect(batchName("us-shop", 20)).toBe("us-shop-20");
  });

  test("expands a base in order, up to the per-batch ceiling", () => {
    expect(batchNames("us-shop", 3)).toEqual([
      "us-shop-01",
      "us-shop-02",
      "us-shop-03",
    ]);
    const twenty = batchNames("us-shop", BATCH_MAX_QUANTITY);
    expect(twenty).toHaveLength(20);
    expect(twenty[19]).toBe("us-shop-20");
  });

  test("the auto-prefilled name is a base like any other", () => {
    expect(batchNames("browser-4821", 2)).toEqual([
      "browser-4821-01",
      "browser-4821-02",
    ]);
  });

  test("the range carries the first and last name for the preview", () => {
    expect(batchNameRange("us-shop", 10)).toEqual({
      first: "us-shop-01",
      last: "us-shop-10",
    });
  });

  test("a numbered base must leave room for its suffix", () => {
    expect(BATCH_BASE_MAX_LENGTH).toBe(NAME_MAX_LENGTH - 3);
    expect(batchBaseFits("a".repeat(BATCH_BASE_MAX_LENGTH))).toBe(true);
    expect(batchBaseFits("a".repeat(BATCH_BASE_MAX_LENGTH + 1))).toBe(false);
    // Counted the way the server counts: characters, not UTF-16 units.
    expect(batchBaseFits("😀".repeat(BATCH_BASE_MAX_LENGTH))).toBe(true);
  });
});

describe("plan quota", () => {
  test("remaining slots need a numeric limit; anything else is unknown", () => {
    expect(remainingProfileQuota(null)).toBeNull();
    expect(remainingProfileQuota(usage({ profileLimit: null }))).toBeNull();
    expect(remainingProfileQuota(usage({}))).toBeNull();
    expect(
      remainingProfileQuota(usage({ profileLimit: 20, profileCount: 17 })),
    ).toBe(3);
  });

  test("an account over its limit has no slots, never a negative count", () => {
    expect(
      remainingProfileQuota(usage({ profileLimit: 2, profileCount: 5 })),
    ).toBe(0);
  });

  test("the effective max is the batch ceiling or the remaining slots, whichever is smaller", () => {
    expect(effectiveMaxQuantity(null)).toBe(BATCH_MAX_QUANTITY);
    expect(
      effectiveMaxQuantity(usage({ profileLimit: 100, profileCount: 70 })),
    ).toBe(BATCH_MAX_QUANTITY);
    expect(
      effectiveMaxQuantity(usage({ profileLimit: 20, profileCount: 17 })),
    ).toBe(3);
    expect(effectiveMaxQuantity(usage({ profileLimit: 2, profileCount: 2 }))).toBe(
      0,
    );
  });

  test("self-hosted reports no limit and keeps the ceiling", () => {
    expect(effectiveMaxQuantity(usage({ profileCount: 40 }))).toBe(
      BATCH_MAX_QUANTITY,
    );
  });
});

describe("quantity input", () => {
  test("clamps into 1…max", () => {
    expect(clampQuantity(3, 20)).toBe(3);
    expect(clampQuantity(0, 20)).toBe(1);
    expect(clampQuantity(25, 20)).toBe(20);
    expect(clampQuantity(2.7, 20)).toBe(2);
    expect(clampQuantity(Number.NaN, 20)).toBe(1);
  });

  test("a full plan still floors the quantity at 1", () => {
    expect(clampQuantity(5, 0)).toBe(1);
  });

  test("reads the digits of what was typed", () => {
    expect(parseQuantity("7")).toBe(7);
    expect(parseQuantity(" 12 ")).toBe(12);
    expect(parseQuantity("1a2")).toBe(12);
    expect(parseQuantity("")).toBeNull();
    expect(parseQuantity("abc")).toBeNull();
  });
});

describe("stop decision", () => {
  test("the plan-limit refusal stops the batch at once", () => {
    expect(isPlanLimitError(planLimitError())).toBe(true);
    expect(batchStopReason(planLimitError(), false)).toBe("plan-limit");
    expect(batchStopReason(planLimitError(), true)).toBe("plan-limit");
  });

  test("any other failure lets the batch continue", () => {
    expect(batchStopReason(new Error("boom"), false)).toBeNull();
    expect(batchStopReason(undefined, false)).toBeNull();
  });

  test("a requested stop ends the batch at the next boundary", () => {
    expect(batchStopReason(undefined, true)).toBe("user");
    expect(batchStopReason(new Error("boom"), true)).toBe("user");
  });

  test("only the plan-limit reason matches", () => {
    expect(isPlanLimitError(new Error("PROFILE_LIMIT_EXCEEDED"))).toBe(false);
    expect(isPlanLimitError({ reason: "CONCURRENT_LIMIT_EXCEEDED" })).toBe(false);
    expect(isPlanLimitError(null)).toBe(false);
  });
});

describe("created id", () => {
  test("reads the created resource in both wire shapes", () => {
    // Open-source server answers { profile }; the cloud API, the bare resource.
    expect(
      createdProfileId({ profile: { id: "prf_1", displayName: "a-01" } }),
    ).toBe("prf_1");
    expect(createdProfileId({ id: "prf_2", displayName: "a-02" })).toBe("prf_2");
  });

  test("yields null for anything without a usable id", () => {
    for (const result of [
      null,
      undefined,
      "prf_3",
      {},
      { profile: null },
      { id: "" },
      { id: 7 },
    ]) {
      expect(createdProfileId(result)).toBeNull();
    }
  });
});

describe("runCreateBatch", () => {
  test("creates every name in order, unstarted, and collects the ids for one batch start", async () => {
    const { calls, create } = fakeCreate({});
    const progress: [number, number][] = [];
    const run = await runCreateBatch({
      names: ["a-01", "a-02", "a-03"],
      startNow: true,
      create,
      stopRequested: () => false,
      onProgress: (position, total) => progress.push([position, total]),
    });
    expect(calls).toEqual([
      { name: "a-01", startImmediately: false },
      { name: "a-02", startImmediately: false },
      { name: "a-03", startImmediately: false },
    ]);
    expect(run).toEqual({
      created: 3,
      createdIds: ["prf_a-01", "prf_a-02", "prf_a-03"],
      failed: [],
      stopReason: null,
      notStarted: 0,
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  test("without start-immediately nothing is collected for a batch start", async () => {
    const { calls, create } = fakeCreate({});
    const run = await runCreateBatch({
      names: ["a-01", "a-02"],
      startNow: false,
      create,
      stopRequested: () => false,
    });
    expect(calls.every((call) => !call.startImmediately)).toBe(true);
    expect(run.created).toBe(2);
    expect(run.createdIds).toEqual([]);
    expect(run.notStarted).toBe(0);
  });

  test("a failed item is recorded and the batch moves on", async () => {
    const refusal = new Error("boom");
    const { calls, create } = fakeCreate({ refused: { "a-02": refusal } });
    const run = await runCreateBatch({
      names: ["a-01", "a-02", "a-03"],
      startNow: true,
      create,
      stopRequested: () => false,
    });
    expect(names(calls)).toEqual(["a-01", "a-02", "a-03"]);
    expect(run.created).toBe(2);
    expect(run.failed).toEqual([{ name: "a-02", error: refusal }]);
    expect(run.createdIds).toEqual(["prf_a-01", "prf_a-03"]);
    expect(run.stopReason).toBeNull();
  });

  test("the plan-limit refusal ends the run, the items after it untouched", async () => {
    const refusal = planLimitError();
    const { calls, create } = fakeCreate({ refused: { "a-02": refusal } });
    const run = await runCreateBatch({
      names: ["a-01", "a-02", "a-03"],
      startNow: true,
      create,
      stopRequested: () => false,
    });
    expect(names(calls)).toEqual(["a-01", "a-02"]);
    expect(run.created).toBe(1);
    expect(run.failed).toEqual([{ name: "a-02", error: refusal }]);
    expect(run.stopReason).toBe("plan-limit");
    // What was created is kept, ready for its batch start.
    expect(run.createdIds).toEqual(["prf_a-01"]);
  });

  test("a stop is honored once the item in flight has settled", async () => {
    const { calls, create } = fakeCreate({});
    let boundaries = 0;
    const run = await runCreateBatch({
      names: ["a-01", "a-02", "a-03"],
      startNow: true,
      create,
      // Stop pressed while the second item is in flight.
      stopRequested: () => ++boundaries > 1,
    });
    expect(names(calls)).toEqual(["a-01", "a-02"]);
    expect(run.created).toBe(2);
    expect(run.stopReason).toBe("user");
    expect(run.failed).toEqual([]);
    expect(run.createdIds).toEqual(["prf_a-01", "prf_a-02"]);
  });

  test("a create that returns no id switches later items to starting on their own", async () => {
    const { calls, create } = fakeCreate({
      result: (name) => (name === "a-01" ? undefined : { id: `prf_${name}` }),
    });
    const run = await runCreateBatch({
      names: ["a-01", "a-02", "a-03"],
      startNow: true,
      create,
      stopRequested: () => false,
    });
    expect(calls.map((call) => call.startImmediately)).toEqual([false, true, true]);
    expect(run.created).toBe(3);
    expect(run.createdIds).toEqual([]);
    expect(run.notStarted).toBe(1);
  });

  test("reads ids from the cloud's bare resource shape", async () => {
    const { create } = fakeCreate({ result: (name) => ({ id: `prf_${name}` }) });
    const run = await runCreateBatch({
      names: ["a-01", "a-02"],
      startNow: true,
      create,
      stopRequested: () => false,
    });
    expect(run.createdIds).toEqual(["prf_a-01", "prf_a-02"]);
    expect(run.notStarted).toBe(0);
  });
});

describe("create dialog", () => {
  const dialog = src("create-browser-dialog.tsx");

  test("resolves the exit once for the whole batch", () => {
    expect(dialog.match(/resolveCreateProxy\(/g)?.length).toBe(1);
  });

  test("quantity above 1 runs the sequential batch and starts it in one call", () => {
    expect(dialog).toContain("if (quantity === 1) {");
    expect(dialog).toContain("await runCreateBatch({");
    expect(dialog).toContain('await adapter.batch("start", run.createdIds)');
  });

  test("the form is one fieldset, so a create in flight locks every control", () => {
    expect(dialog).toMatch(/<fieldset\s+disabled=\{busy\}/);
  });

  test("a full plan or an unfittable base blocks submit", () => {
    expect(dialog).toContain("const planFull = maxQuantity < 1;");
    expect(dialog).toContain(
      'const canSubmit = base !== "" && !planFull && !baseTooLong;',
    );
  });
});

describe("batch copy", () => {
  test("every locale carries the batch strings with their arguments", () => {
    for (const locale of LOCALES) {
      const m = messages(locale);
      for (const key of [
        "close",
        "batchQuantity",
        "batchQuantityLess",
        "batchQuantityMore",
        "batchPlanLimitNote",
        "batchStop",
        "batchStoppedByUser",
        "batchStoppedPlanLimit",
        "batchNotCreated",
      ] as const) {
        expect(m[key].trim().length).toBeGreaterThan(0);
      }
      const preview = m.batchNamePreview("us-shop-01", "us-shop-10");
      expect(preview).toContain("us-shop-01");
      expect(preview).toContain("us-shop-10");
      expect(m.batchProgress(3, 10)).toContain("3");
      expect(m.batchProgress(3, 10)).toContain("10");
      expect(m.batchSummaryCreated(7, 10)).toContain("7");
      expect(m.batchSummaryCreated(7, 10)).toContain("10");
      expect(m.batchNameTooLong(61)).toContain("61");
      expect(m.batchNotStarted(1)).toContain("1");
    }
  });
});
