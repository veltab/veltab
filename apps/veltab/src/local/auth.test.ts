import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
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

describe("LocalAuth ADMIN_PASSWORD rotation", () => {
  const ROTATED_PASSWORD = "rotated-password-456";

  function seededDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "veltab-auth-rotate-"));
    new LocalAuth(dir, ADMIN_PASSWORD, BOOTSTRAP_KEY);
    return dir;
  }

  function usersFile(dir: string): string {
    return readFileSync(join(dir, "users.json"), "utf8");
  }

  function logSpy() {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    return { lines, spy };
  }

  test("boot with the same password leaves the stored hash untouched and logs nothing", () => {
    const dir = seededDir();
    const before = usersFile(dir);
    const { lines, spy } = logSpy();
    try {
      const auth = new LocalAuth(dir, ADMIN_PASSWORD, BOOTSTRAP_KEY);
      expect(auth.login("admin", ADMIN_PASSWORD)?.role).toBe("admin");
    } finally {
      spy.mockRestore();
    }
    expect(usersFile(dir)).toBe(before);
    expect(lines).toEqual([]);
  });

  test("boot with a rotated ADMIN_PASSWORD replaces the stored credential", () => {
    const dir = seededDir();
    const before = usersFile(dir);
    const { lines, spy } = logSpy();
    let auth: LocalAuth;
    try {
      auth = new LocalAuth(dir, ROTATED_PASSWORD, BOOTSTRAP_KEY);
    } finally {
      spy.mockRestore();
    }
    expect(usersFile(dir)).not.toBe(before);
    expect(lines).toEqual(["veltab: admin password updated from ADMIN_PASSWORD"]);
    expect(auth!.login("admin", ROTATED_PASSWORD)?.role).toBe("admin");
    expect(() => auth!.login("admin", ADMIN_PASSWORD)).toThrow(
      "wrong username or password",
    );
  });

  test("boot with ADMIN_PASSWORD unset leaves the stored credential untouched", () => {
    const dir = seededDir();
    const before = usersFile(dir);
    const auth = new LocalAuth(dir, "", BOOTSTRAP_KEY);
    expect(usersFile(dir)).toBe(before);
    expect(auth.login("admin", ADMIN_PASSWORD)?.role).toBe("admin");
  });
});
