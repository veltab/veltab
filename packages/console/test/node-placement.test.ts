import { describe, expect, test } from "bun:test";
import type { BrowserNode } from "../src/adapter";
import {
  defaultPlacement,
  isUsableNode,
  usableNodes,
} from "../src/node-placement";

function node(partial: Partial<BrowserNode>): BrowserNode {
  return {
    id: "n1",
    displayName: "Node 1",
    healthy: true,
    runningProfiles: 1,
    capacityProfiles: 8,
    ...partial,
  };
}

describe("node picker availability filter", () => {
  test("a healthy node below capacity is usable", () => {
    expect(isUsableNode(node({}))).toBe(true);
  });

  test("offline, disabled and full nodes are not usable", () => {
    expect(isUsableNode(node({ healthy: false }))).toBe(false);
    expect(isUsableNode(node({ disabled: true }))).toBe(false);
    expect(
      isUsableNode(node({ runningProfiles: 8, capacityProfiles: 8 })),
    ).toBe(false);
    expect(
      isUsableNode(node({ runningProfiles: 9, capacityProfiles: 8 })),
    ).toBe(false);
  });

  test("usableNodes keeps order and drops the rest", () => {
    const list = [
      node({ id: "a" }),
      node({ id: "b", healthy: false }),
      node({ id: "c", runningProfiles: 3 }),
    ];
    expect(usableNodes(list).map((n) => n.id)).toEqual(["a", "c"]);
  });

  test("no usable node means no self-hosted option at all", () => {
    const list = [
      node({ id: "a", healthy: false }),
      node({ id: "b", disabled: true }),
    ];
    expect(usableNodes(list)).toEqual([]);
    expect(defaultPlacement(list)).toBe("containers");
  });
});

describe("node picker default placement", () => {
  test("priority node is preselected", () => {
    const list = [node({ id: "a" }), node({ id: "b", priority: true })];
    expect(defaultPlacement(list)).toBe("node:b");
  });

  test("an unusable priority node does not win the default", () => {
    const list = [
      node({ id: "a" }),
      node({ id: "b", priority: true, healthy: false }),
    ];
    expect(defaultPlacement(list)).toBe("containers");
  });

  test("without a priority node the default stays on the cloud", () => {
    expect(defaultPlacement([node({ id: "a" })])).toBe("containers");
    expect(defaultPlacement([])).toBe("containers");
  });
});
