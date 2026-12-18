import { describe, expect, test } from "bun:test";
import {
  displayedEngine,
  ENGINE_IDS,
  engineToSend,
  nodeEngineSet,
  primaryEngine,
  serverEnginePick,
} from "../src/engine-selection";

describe("engine catalog", () => {
  test("catalog order and primary come from the contract", () => {
    expect(ENGINE_IDS).toEqual(["camoucat", "clearcote", "adryfish"]);
    expect(primaryEngine()).toBe("camoucat");
  });
});

describe("nodeEngineSet", () => {
  test("narrows to known engines in catalog order", () => {
    expect(nodeEngineSet(["adryfish", "camoucat"])).toEqual([
      "camoucat",
      "adryfish",
    ]);
    expect(nodeEngineSet(["adryfish"])).toEqual(["adryfish"]);
  });

  test("null when the node reports nothing usable", () => {
    expect(nodeEngineSet(undefined)).toBeNull();
    expect(nodeEngineSet(null)).toBeNull();
    expect(nodeEngineSet([])).toBeNull();
    expect(nodeEngineSet(["unknown"])).toBeNull();
  });
});

describe("serverEnginePick", () => {
  test("containers placement rides the platform default", () => {
    expect(serverEnginePick("camoucat", null)).toBe("camoucat");
    expect(serverEnginePick("clearcote", null)).toBe("clearcote");
  });

  test("a node that supports the default keeps it", () => {
    expect(serverEnginePick("camoucat", ["camoucat", "adryfish"])).toBe(
      "camoucat",
    );
  });

  test("a node that cannot run the default falls back to its first engine", () => {
    expect(serverEnginePick("camoucat", ["adryfish"])).toBe("adryfish");
    expect(serverEnginePick("camoucat", ["clearcote", "adryfish"])).toBe(
      "clearcote",
    );
  });
});

describe("displayedEngine", () => {
  test("shows the user's pick when the placement supports it", () => {
    expect(displayedEngine("adryfish", "camoucat", null)).toBe("adryfish");
    expect(displayedEngine("adryfish", "camoucat", ["adryfish"])).toBe(
      "adryfish",
    );
  });

  test("shows the server's pick when the node cannot run the user's pick", () => {
    expect(displayedEngine("camoucat", "camoucat", ["adryfish"])).toBe(
      "adryfish",
    );
    expect(
      displayedEngine("adryfish", "camoucat", ["clearcote", "camoucat"]),
    ).toBe("camoucat");
  });
});

describe("engineToSend", () => {
  const base = { defaultEngine: "camoucat" as const, serverHasDefault: true };

  test("omits the field when the pick is what the server would choose", () => {
    expect(
      engineToSend({ ...base, displayed: "camoucat", nodeEngines: null }),
    ).toBeUndefined();
    // Single-engine node: the server re-pins on its own (ADR-0048).
    expect(
      engineToSend({
        ...base,
        displayed: "adryfish",
        nodeEngines: ["adryfish"],
      }),
    ).toBeUndefined();
  });

  test("sends a differing pick the placement supports", () => {
    expect(
      engineToSend({ ...base, displayed: "clearcote", nodeEngines: null }),
    ).toBe("clearcote");
    expect(
      engineToSend({
        ...base,
        displayed: "adryfish",
        nodeEngines: ["clearcote", "adryfish"],
      }),
    ).toBe("adryfish");
  });

  test("editions without a server default always send the displayed engine", () => {
    expect(
      engineToSend({
        displayed: "camoucat",
        defaultEngine: "camoucat",
        nodeEngines: null,
        serverHasDefault: false,
      }),
    ).toBe("camoucat");
  });
});
