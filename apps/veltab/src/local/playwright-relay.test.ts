import { describe, expect, test } from "bun:test";
import { PlaywrightRelayRegistry, playwrightRefusal } from "./playwright-relay";

const base = {
  identity: { role: "admin" } as { role: string } | null,
  record: { engine: "firefox" } as { engine: string } | null,
  running: true,
  controller: "idle",
  alreadyConnected: false,
};

describe("playwrightRefusal", () => {
  test("allows an operator on a running firefox profile", () => {
    expect(playwrightRefusal(base)).toBeNull();
    expect(playwrightRefusal({ ...base, identity: { role: "operator" } })).toBeNull();
    expect(playwrightRefusal({ ...base, controller: "automation" })).toBeNull();
  });

  test("refuses without an identity", () => {
    const refusal = playwrightRefusal({ ...base, identity: null });
    expect(refusal?.status).toBe(401);
    expect(refusal?.reason).toBe("UNAUTHENTICATED");
  });

  test("refuses viewers", () => {
    const refusal = playwrightRefusal({ ...base, identity: { role: "viewer" } });
    expect(refusal?.status).toBe(403);
    expect(refusal?.reason).toBe("PERMISSION_DENIED");
  });

  test("refuses unknown profiles", () => {
    const refusal = playwrightRefusal({ ...base, record: null });
    expect(refusal?.status).toBe(404);
    expect(refusal?.reason).toBe("PROFILE_NOT_FOUND");
  });

  test("refuses chromium profiles (empty engine means chromium)", () => {
    for (const engine of ["chromium", ""]) {
      const refusal = playwrightRefusal({ ...base, record: { engine } });
      expect(refusal?.status).toBe(409);
      expect(refusal?.reason).toBe("PLAYWRIGHT_ENGINE_UNSUPPORTED");
    }
  });

  test("refuses stopped profiles", () => {
    const refusal = playwrightRefusal({ ...base, running: false });
    expect(refusal?.status).toBe(409);
    expect(refusal?.reason).toBe("PROFILE_NOT_RUNNING");
  });

  test("refuses while a human lease is held", () => {
    const refusal = playwrightRefusal({ ...base, controller: "human" });
    expect(refusal?.status).toBe(409);
    expect(refusal?.reason).toBe("LEASE_HELD");
  });

  test("refuses a second external client", () => {
    const refusal = playwrightRefusal({ ...base, alreadyConnected: true });
    expect(refusal?.status).toBe(409);
    expect(refusal?.reason).toBe("PLAYWRIGHT_CONNECTION_LIMIT");
  });

  test("earlier checks win over later ones", () => {
    // A stopped chromium profile reports the engine problem first,
    // matching the cloud gateway's check order.
    const refusal = playwrightRefusal({
      ...base,
      record: { engine: "chromium" },
      running: false,
      alreadyConnected: true,
    });
    expect(refusal?.reason).toBe("PLAYWRIGHT_ENGINE_UNSUPPORTED");
  });
});

describe("PlaywrightRelayRegistry", () => {
  test("acquire / has / release round-trip per profile", () => {
    const registry = new PlaywrightRelayRegistry();
    expect(registry.has("p1")).toBe(false);
    registry.acquire("p1");
    expect(registry.has("p1")).toBe(true);
    expect(registry.has("p2")).toBe(false);
    registry.release("p1");
    expect(registry.has("p1")).toBe(false);
    registry.release("p1");
    expect(registry.has("p1")).toBe(false);
  });
});
