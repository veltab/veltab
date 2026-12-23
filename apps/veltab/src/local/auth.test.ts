import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalAuth } from "./auth";
import { ApiKeyStore } from "./api-keys";

const ADMIN_PASSWORD = "admin-password-123";
const BOOTSTRAP_KEY = "bootstrap-static-key";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "veltab-auth-"));
  const store = new ApiKeyStore(dir);
  const auth = new LocalAuth(dir, ADMIN_PASSWORD, BOOTSTRAP_KEY, store);
  return { auth, store };
}

function bearer(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

describe("LocalAuth with managed keys", () => {
  test("the static bootstrap API_KEY still authenticates as admin", () => {
    const { auth } = fixture();
    expect(auth.identify(bearer(BOOTSTRAP_KEY))).toEqual({
      username: "api-key",
      role: "admin",
      viaApiKey: true,
    });
    expect(auth.identify(bearer("wrong"))).toBeNull();
  });

  test("a managed key authenticates with its role and browser scope", () => {
    const { auth, store } = fixture();
    const { plaintext } = store.create({
      displayName: "scoped",
      role: "operator",
      profileIds: ["p1", "p2"],
      expiresAt: null,
    });
    const identity = auth.identify(bearer(plaintext));
    expect(identity?.role).toBe("operator");
    expect(identity?.profileIds).toEqual(["p1", "p2"]);
    expect(identity?.keyId).toBeDefined();
  });

  test("a revoked managed key stops authenticating", () => {
    const { auth, store } = fixture();
    const { record, plaintext } = store.create({
      displayName: "temp",
      role: "admin",
      profileIds: [],
      expiresAt: null,
    });
    expect(auth.identify(bearer(plaintext))).not.toBeNull();
    store.revoke(record.id);
    expect(auth.identify(bearer(plaintext))).toBeNull();
  });

  test("session login is unchanged", () => {
    const { auth } = fixture();
    const login = auth.login("admin", ADMIN_PASSWORD);
    expect(login?.role).toBe("admin");
    const headers = new Headers({ cookie: `fp_session=${login!.token}` });
    expect(auth.identify(headers)).toEqual({ username: "admin", role: "admin", viaApiKey: false });
  });
});
