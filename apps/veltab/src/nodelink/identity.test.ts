import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadRegistration,
  retirePlatformKey,
  saveRegistration,
  trustedPlatformKeys,
  updatePlatformKey,
  type RegistrationState,
} from "./identity";

const dirs: string[] = [];

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "veltab-identity-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function baseState(): RegistrationState {
  return {
    nodeId: "nod_test",
    hostname: "n-nod_test.veltab.app",
    platformPublicKey: "key-one",
    platformKeyId: "platform-1",
    protocolVersion: 1,
    minProtocolVersion: 1,
    heartbeatIntervalSeconds: 30,
  };
}

describe("platform key rotation state", () => {
  test("rotating to a new keyId demotes the current key to previous", () => {
    const dir = makeDataDir();
    const state = updatePlatformKey(dir, baseState(), "key-two", "platform-2");
    expect(state.platformKeyId).toBe("platform-2");
    expect(state.platformPublicKey).toBe("key-two");
    expect(state.previousPlatformKeyId).toBe("platform-1");
    expect(state.previousPlatformPublicKey).toBe("key-one");
    expect(trustedPlatformKeys(state)).toEqual([
      { publicKey: "key-two", keyId: "platform-2" },
      { publicKey: "key-one", keyId: "platform-1" },
    ]);
    // The demotion is persisted, not just in memory.
    const loaded = loadRegistration(dir);
    expect(loaded?.previousPlatformKeyId).toBe("platform-1");
    expect(loaded?.previousPlatformPublicKey).toBe("key-one");
  });

  test("a second rotation replaces the older previous key", () => {
    const dir = makeDataDir();
    let state = updatePlatformKey(dir, baseState(), "key-two", "platform-2");
    state = updatePlatformKey(dir, state, "key-three", "platform-3");
    expect(state.platformKeyId).toBe("platform-3");
    expect(state.previousPlatformKeyId).toBe("platform-2");
    expect(trustedPlatformKeys(state)).toHaveLength(2);
  });

  test("re-announcing the current keyId refreshes material without demoting", () => {
    const dir = makeDataDir();
    const state = updatePlatformKey(dir, baseState(), "key-one-b", "platform-1");
    expect(state.platformPublicKey).toBe("key-one-b");
    expect(state.previousPlatformKeyId).toBeUndefined();
  });

  test("retiring the previous key drops it from the trusted set", () => {
    const dir = makeDataDir();
    let state = updatePlatformKey(dir, baseState(), "key-two", "platform-2");
    state = retirePlatformKey(dir, state, "platform-1");
    expect(state.previousPlatformKeyId).toBeUndefined();
    expect(state.previousPlatformPublicKey).toBeUndefined();
    expect(trustedPlatformKeys(state)).toEqual([{ publicKey: "key-two", keyId: "platform-2" }]);
    expect(loadRegistration(dir)?.previousPlatformKeyId).toBeUndefined();
  });

  test("retiring the current or an unknown key is a no-op", () => {
    const dir = makeDataDir();
    let state = updatePlatformKey(dir, baseState(), "key-two", "platform-2");
    state = retirePlatformKey(dir, state, "platform-2");
    expect(state.platformKeyId).toBe("platform-2");
    expect(state.previousPlatformKeyId).toBe("platform-1");
    state = retirePlatformKey(dir, state, "platform-99");
    expect(state.previousPlatformKeyId).toBe("platform-1");
  });

  test("a registration saved without previous-key fields loads cleanly", () => {
    const dir = makeDataDir();
    saveRegistration(dir, baseState());
    const loaded = loadRegistration(dir);
    expect(loaded?.platformKeyId).toBe("platform-1");
    expect(loaded?.previousPlatformKeyId).toBeUndefined();
  });
});
