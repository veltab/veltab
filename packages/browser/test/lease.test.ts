import { describe, expect, test } from "bun:test";
import {
  acquire,
  acquireDecision,
  acquireWithKind,
  emptyLease,
  emptyLeaseEntry,
  heartbeat,
  heartbeatLease,
  holderKindOf,
  holderKindOfEntry,
  humanLease,
  leaseSnapshot,
  leaseTtlMs,
  LeaseManager,
  LEASE_TTL_MS,
  OPERATOR_HEARTBEAT_MS,
  OPERATOR_LEASE_TTL_MS,
  tryAcquire,
  type LeaseEntryState,
  type LeaseState,
} from "../src/lease";

const HUMAN_TTL_MS = 10 * 60_000;

function entryWith(
  holder: string,
  kind: "human" | "operator",
  expiresAt: number,
): LeaseEntryState {
  return { ...emptyLeaseEntry(0), holder, holderKind: kind, expiresAt };
}

describe("acquireDecision", () => {
  const free = { holder: "", holderKind: "human" as const, expiresAt: 0 };
  const heldBy = (
    holder: string,
    kind: "human" | "operator",
    expiresAt = 100,
  ) => ({ holder, holderKind: kind, expiresAt });

  test("a free lease acquires for either kind, no preemption", () => {
    for (const kind of ["human", "operator"] as const) {
      expect(
        acquireDecision(free, { holder: "x", kind, force: false, now: 0 }),
      ).toEqual({ allowed: true, preemptedOperator: false });
    }
  });

  test("an expired lease acquires for either kind, no preemption", () => {
    const expired = heldBy("op-1", "operator");
    for (const kind of ["human", "operator"] as const) {
      expect(
        acquireDecision(expired, {
          holder: "x",
          kind,
          force: false,
          now: 100,
        }),
      ).toEqual({ allowed: true, preemptedOperator: false });
    }
  });

  test("the current holder always renews", () => {
    const held = heldBy("op-1", "operator");
    expect(
      acquireDecision(held, {
        holder: "op-1",
        kind: "operator",
        force: false,
        now: 50,
      }),
    ).toEqual({ allowed: true, preemptedOperator: false });
  });

  test("human preempts an active operator lease, force or not", () => {
    const held = heldBy("op-1", "operator");
    for (const force of [false, true]) {
      expect(
        acquireDecision(held, {
          holder: "user-1",
          kind: "human",
          force,
          now: 50,
        }),
      ).toEqual({ allowed: true, preemptedOperator: true });
    }
  });

  test("operator never displaces a human, force or not", () => {
    const held = heldBy("user-1", "human");
    for (const force of [false, true]) {
      expect(
        acquireDecision(held, {
          holder: "op-1",
          kind: "operator",
          force,
          now: 50,
        }),
      ).toEqual({ allowed: false, preemptedOperator: false });
    }
  });

  test("operator never displaces another operator, force or not", () => {
    const held = heldBy("op-1", "operator");
    for (const force of [false, true]) {
      expect(
        acquireDecision(held, {
          holder: "op-2",
          kind: "operator",
          force,
          now: 50,
        }),
      ).toEqual({ allowed: false, preemptedOperator: false });
    }
  });

  test("human over human still needs force", () => {
    const held = heldBy("user-1", "human");
    expect(
      acquireDecision(held, {
        holder: "user-2",
        kind: "human",
        force: false,
        now: 50,
      }),
    ).toEqual({ allowed: false, preemptedOperator: false });
    expect(
      acquireDecision(held, {
        holder: "user-2",
        kind: "human",
        force: true,
        now: 50,
      }),
    ).toEqual({ allowed: true, preemptedOperator: false });
  });
});

describe("tryAcquire (self-hosted shape)", () => {
  test("operator acquire stamps the kind and the 2-minute TTL", () => {
    const result = tryAcquire(emptyLeaseEntry(0), {
      holder: "op-1",
      force: false,
      now: 1_000,
      kind: "operator",
      leaseMinutes: 10,
    });
    expect(result.acquired).toBe(true);
    expect(result.preemptedOperator).toBe(false);
    expect(result.entry.holderKind).toBe("operator");
    expect(result.entry.expiresAt).toBe(1_000 + OPERATOR_LEASE_TTL_MS);
    expect(OPERATOR_LEASE_TTL_MS).toBe(120_000);
  });

  test("human acquire keeps the leaseMinutes TTL and human kind", () => {
    const result = tryAcquire(emptyLeaseEntry(0), {
      holder: "user-1",
      force: false,
      now: 1_000,
    });
    expect(result.acquired).toBe(true);
    expect(result.entry.holderKind).toBe("human");
    expect(result.entry.expiresAt).toBe(1_000 + HUMAN_TTL_MS);
  });

  test("human over operator preempts and reports it", () => {
    const entry = entryWith("op-1", "operator", 100_000);
    const result = tryAcquire(entry, {
      holder: "user-1",
      force: false,
      now: 50_000,
    });
    expect(result.acquired).toBe(true);
    expect(result.preemptedOperator).toBe(true);
    expect(result.entry.holder).toBe("user-1");
    expect(result.entry.holderKind).toBe("human");
    expect(result.entry.expiresAt).toBe(50_000 + HUMAN_TTL_MS);
  });

  test("operator over human is refused, entry untouched", () => {
    const entry = entryWith("user-1", "human", 100_000);
    const result = tryAcquire(entry, {
      holder: "op-1",
      force: true,
      now: 50_000,
      kind: "operator",
    });
    expect(result.acquired).toBe(false);
    expect(result.holder).toBe("user-1");
    expect(result.entry).toBe(entry);
  });

  test("operator over operator is refused; the holder renews", () => {
    const entry = entryWith("op-1", "operator", 100_000);
    const refused = tryAcquire(entry, {
      holder: "op-2",
      force: false,
      now: 50_000,
      kind: "operator",
    });
    expect(refused.acquired).toBe(false);
    expect(refused.holder).toBe("op-1");
    const renewed = tryAcquire(entry, {
      holder: "op-1",
      force: false,
      now: 50_000,
      kind: "operator",
    });
    expect(renewed.acquired).toBe(true);
    expect(renewed.entry.expiresAt).toBe(50_000 + OPERATOR_LEASE_TTL_MS);
  });

  test("a legacy entry without holderKind reads as a human lease", () => {
    const legacy: LeaseEntryState = {
      ...emptyLeaseEntry(0),
      holder: "user-1",
      expiresAt: 100_000,
    };
    delete legacy.holderKind;
    expect(holderKindOfEntry(legacy)).toBe("human");
    const refused = tryAcquire(legacy, {
      holder: "op-1",
      force: false,
      now: 50_000,
      kind: "operator",
    });
    expect(refused.acquired).toBe(false);
  });
});

describe("operator heartbeat and expiry", () => {
  test("20s beats keep an operator lease alive past its TTL", () => {
    let entry = tryAcquire(emptyLeaseEntry(0), {
      holder: "op-1",
      force: false,
      now: 0,
      kind: "operator",
    }).entry;
    // Ten beats at the expected cadence: 200s of work, well past
    // the 120s TTL a single acquire would have lapsed at.
    for (let beat = 1; beat <= 10; beat++) {
      entry = heartbeatLease(entry, {
        holder: "op-1",
        now: beat * OPERATOR_HEARTBEAT_MS,
      });
    }
    const after = 10 * OPERATOR_HEARTBEAT_MS;
    expect(humanLease(entry, after)).toBe("op-1");
    expect(entry.expiresAt).toBe(after + OPERATOR_LEASE_TTL_MS);
  });

  test("an operator lease lapses at the TTL without beats", () => {
    const entry = tryAcquire(emptyLeaseEntry(0), {
      holder: "op-1",
      force: false,
      now: 0,
      kind: "operator",
    }).entry;
    expect(humanLease(entry, OPERATOR_LEASE_TTL_MS - 1)).toBe("op-1");
    expect(humanLease(entry, OPERATOR_LEASE_TTL_MS)).toBe("");
  });

  test("a heartbeat from anyone else is a no-op", () => {
    const entry = entryWith("op-1", "operator", 100_000);
    expect(heartbeatLease(entry, { holder: "op-2", now: 50_000 })).toBe(entry);
  });

  test("a human heartbeat still extends by leaseMinutes", () => {
    const entry = entryWith("user-1", "human", 100_000);
    const next = heartbeatLease(entry, { holder: "user-1", now: 50_000 });
    expect(next.expiresAt).toBe(50_000 + HUMAN_TTL_MS);
  });
});

describe("leaseSnapshot", () => {
  test("an operator-held entry snapshots with its kind", () => {
    const entry = entryWith("op-1", "operator", 100_000);
    const snapshot = leaseSnapshot(entry, 50_000);
    expect(snapshot.holder).toBe("op-1");
    expect(snapshot.holderKind).toBe("operator");
    expect(snapshot.controller).toBe("human");
  });

  test("a human-held entry snapshots with its kind", () => {
    const entry = entryWith("user-1", "human", 100_000);
    expect(leaseSnapshot(entry, 50_000).holderKind).toBe("human");
  });
});

describe("LeaseManager operator surface", () => {
  test("operator acquire, rival refused, human preempts with event", () => {
    const manager = new LeaseManager();
    const preempted: string[] = [];
    const humanAcquired: string[] = [];
    manager.onOperatorPreempted = (id) => preempted.push(id);
    manager.onHumanAcquire = (id) => humanAcquired.push(id);

    expect(manager.tryAcquireOperator("p1", "op-1")).toEqual({
      holder: "op-1",
      acquired: true,
    });
    expect(manager.tryAcquireOperator("p1", "op-2")).toEqual({
      holder: "op-1",
      acquired: false,
    });
    expect(manager.state("p1").holderKind).toBe("operator");

    expect(manager.tryAcquire("p1", "user-1", false)).toEqual({
      holder: "user-1",
      acquired: true,
    });
    expect(preempted).toEqual(["p1"]);
    expect(humanAcquired).toEqual(["p1"]);
    expect(manager.state("p1").holderKind).toBe("human");
  });

  test("no preemption event for a plain human acquire", () => {
    const manager = new LeaseManager();
    const preempted: string[] = [];
    manager.onOperatorPreempted = (id) => preempted.push(id);
    manager.tryAcquire("p1", "user-1", false);
    expect(preempted).toEqual([]);
  });

  test("an operator is refused while a human holds the lease", () => {
    const manager = new LeaseManager();
    manager.tryAcquire("p1", "user-1", false);
    expect(manager.tryAcquireOperator("p1", "op-1")).toEqual({
      holder: "user-1",
      acquired: false,
    });
  });
});

describe("cloud/DO shape (LeaseState)", () => {
  test("operator acquire stamps kind, TTL and a fresh metering span", () => {
    const result = acquireWithKind(emptyLease(), "op-1", "operator", 1_000);
    expect(result.ok).toBe(true);
    expect(result.preemptedOperator).toBe(false);
    expect(result.state.holderKind).toBe("operator");
    expect(result.state.expiresAt).toBe(1_000 + OPERATOR_LEASE_TTL_MS);
    expect(result.state.holderSince).toBe(1_000);
  });

  test("human acquire preempts an operator lease", () => {
    const held = acquireWithKind(emptyLease(), "op-1", "operator", 0).state;
    const result = acquireWithKind(held, "user-1", "human", 50_000);
    expect(result.ok).toBe(true);
    expect(result.preemptedOperator).toBe(true);
    expect(result.state.holder).toBe("user-1");
    expect(result.state.holderKind).toBe("human");
    expect(result.state.expiresAt).toBe(50_000 + LEASE_TTL_MS);
    expect(result.state.holderSince).toBe(50_000);
    // The plain human acquire() path preempts the same way.
    expect(acquire(held, "user-1", 50_000).ok).toBe(true);
  });

  test("operator acquires over human and operator holders refuse", () => {
    const humanHeld = acquire(emptyLease(), "user-1", 0).state;
    const overHuman = acquireWithKind(humanHeld, "op-1", "operator", 1_000);
    expect(overHuman.ok).toBe(false);
    expect(overHuman.state).toBe(humanHeld);

    const operatorHeld =
      acquireWithKind(emptyLease(), "op-1", "operator", 0).state;
    const overOperator = acquireWithKind(operatorHeld, "op-2", "operator", 1_000);
    expect(overOperator.ok).toBe(false);
    expect(overOperator.state).toBe(operatorHeld);
  });

  test("an operator renewal keeps the metering span", () => {
    const held = acquireWithKind(emptyLease(), "op-1", "operator", 0).state;
    const renewed = acquireWithKind(held, "op-1", "operator", 50_000);
    expect(renewed.ok).toBe(true);
    expect(renewed.state.holderSince).toBe(0);
    expect(renewed.state.expiresAt).toBe(50_000 + OPERATOR_LEASE_TTL_MS);
  });

  test("a legacy state without holderKind reads as a human lease", () => {
    const legacy: LeaseState = {
      holder: "user-1",
      expiresAt: 100_000,
      automationAt: 0,
      watchers: {},
    };
    expect(holderKindOf(legacy)).toBe("human");
    expect(acquireWithKind(legacy, "op-1", "operator", 50_000).ok).toBe(false);
  });

  test("heartbeats extend by the holder kind's TTL", () => {
    const operatorHeld =
      acquireWithKind(emptyLease(), "op-1", "operator", 0).state;
    const operatorBeat = heartbeat(operatorHeld, "op-1", 20_000);
    expect(operatorBeat.ok).toBe(true);
    expect(operatorBeat.state.expiresAt).toBe(20_000 + OPERATOR_LEASE_TTL_MS);

    const humanHeld = acquire(emptyLease(), "user-1", 0).state;
    const humanBeat = heartbeat(humanHeld, "user-1", 20_000);
    expect(humanBeat.ok).toBe(true);
    expect(humanBeat.state.expiresAt).toBe(20_000 + LEASE_TTL_MS);
  });

  test("human acquire semantics are unchanged", () => {
    const held = acquire(emptyLease(), "user-1", 0).state;
    expect(acquire(held, "user-2", 1_000).ok).toBe(false);
    const renewed = acquire(held, "user-1", 1_000);
    expect(renewed.ok).toBe(true);
    expect(renewed.state.holderSince).toBe(0);
    expect(leaseTtlMs("human")).toBe(LEASE_TTL_MS);
  });
});
