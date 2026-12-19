/**
 * The host contract test suite: every BrowserHost implementation
 * must pass these. Run against FakeHost in every CI run, and
 * against real runtimes (Docker in S4, Cloudflare Containers in
 * the cloud repo) in integration. The suite takes a minimal test
 * interface so any runner (bun:test, vitest) can drive it.
 */

import type { ServiceName } from "@veltab/contract";
import type { BrowserHost } from "./ports";

export interface TestDriver {
  test(name: string, fn: () => Promise<void> | void): void | Promise<void>;
}

const LABELS = { "veltab.managed-by": "veltab", "veltab.profile": "p1" };

const SPEC = {
  ref: "fp-p1",
  image: "veltab-browser:chromium-test",
  env: { FINGERPRINT_SEED: "123" },
  labels: LABELS,
};

/**
 * Register the contract suite against a freshly created host per
 * test (the factory must return an isolated host).
 */
export function hostContractTests(driver: TestDriver, makeHost: () => BrowserHost): void {
  driver.test("start is idempotent and reports running", async () => {
    const host = makeHost();
    const first = await host.runtime.start(SPEC);
    const second = await host.runtime.start(SPEC);
    if (!first.running || !second.running) throw new Error("instance not running after start");
    if (second.ref !== first.ref) throw new Error("start returned a different ref");
  });

  driver.test("inspect returns null for unknown refs", async () => {
    const host = makeHost();
    if ((await host.runtime.inspect("fp-missing")) !== null) {
      throw new Error("inspect should return null for a missing instance");
    }
    await host.runtime.start(SPEC);
    const found = await host.runtime.inspect(SPEC.ref);
    if (!found || found.ref !== SPEC.ref) throw new Error("inspect lost the instance");
  });

  driver.test("stop then start preserves the instance ref", async () => {
    const host = makeHost();
    await host.runtime.start(SPEC);
    await host.runtime.stop(SPEC.ref);
    const stopped = await host.runtime.inspect(SPEC.ref);
    if (!stopped || stopped.running) throw new Error("stop did not stop the instance");
    await host.runtime.start(SPEC);
    const restarted = await host.runtime.inspect(SPEC.ref);
    if (!restarted?.running) throw new Error("restart failed");
  });

  driver.test("remove drops the instance", async () => {
    const host = makeHost();
    await host.runtime.start(SPEC);
    await host.runtime.remove(SPEC.ref);
    if ((await host.runtime.inspect(SPEC.ref)) !== null) {
      throw new Error("remove left the instance behind");
    }
  });

  driver.test("list filters by labels", async () => {
    const host = makeHost();
    await host.runtime.start(SPEC);
    await host.runtime.start({
      ...SPEC,
      ref: "fp-p2",
      labels: { "veltab.managed-by": "veltab", "veltab.profile": "p2" },
    });
    const mine = await host.runtime.list({ labels: { "veltab.profile": "p1" } });
    if (mine.length !== 1 || mine[0]!.ref !== "fp-p1") {
      throw new Error(`label filter wrong: ${JSON.stringify(mine.map((i) => i.ref))}`);
    }
    const all = await host.runtime.list({ labels: { "veltab.managed-by": "veltab" } });
    if (all.length !== 2) throw new Error("managed-by filter wrong");
  });

  driver.test("connect refuses unknown or stopped instances", async () => {
    const host = makeHost();
    let threw = false;
    try {
      await host.runtime.connect("fp-missing", "sidecar");
    } catch {
      threw = true;
    }
    if (!threw) throw new Error("connect to missing instance must throw");
    await host.runtime.start(SPEC);
    await host.runtime.stop(SPEC.ref);
    threw = false;
    try {
      await host.runtime.connect(SPEC.ref, "sidecar");
    } catch {
      threw = true;
    }
    if (!threw) throw new Error("connect to a stopped instance must throw");
  });

  driver.test("data roundtrip: restore then readAll", async () => {
    const host = makeHost();
    await host.runtime.start(SPEC);
    const payload = new TextEncoder().encode("fake-tar-gz-bytes");
    const data = await host.data(SPEC.ref);
    await data.restore(payload);
    const out = await data.readAll();
    if (new TextDecoder().decode(out) !== "fake-tar-gz-bytes") {
      throw new Error("readAll did not return the restored bytes");
    }
  });

  driver.test("data is unavailable for a missing instance", async () => {
    const host = makeHost();
    let threw = false;
    try {
      await host.data("fp-missing");
    } catch {
      threw = true;
    }
    if (!threw) throw new Error("data() for a missing instance must throw");
  });

  driver.test("extensions install / list / remove", async () => {
    const host = makeHost();
    await host.runtime.start(SPEC);
    const data = await host.data(SPEC.ref);
    await data.installExtension("ublock-origin", new TextEncoder().encode("zip"));
    const listed = await data.listExtensions();
    if (listed.length !== 1 || listed[0]!.name !== "ublock-origin") {
      throw new Error(`extension list wrong: ${JSON.stringify(listed)}`);
    }
    await data.removeExtension("ublock-origin");
    if ((await data.listExtensions()).length !== 0) {
      throw new Error("extension removal failed");
    }
  });

  driver.test("blob store put/get/delete/list", async () => {
    const host = makeHost();
    const key = "profiles/p1/snapshots/s1.tar.gz";
    await host.blobs.put(key, new TextEncoder().encode("blob"), {
      label: "first",
    });
    const got = await host.blobs.get(key);
    if (!got || new TextDecoder().decode(got) !== "blob") {
      throw new Error("blob roundtrip failed");
    }
    const listed = await host.blobs.list("profiles/p1/snapshots/");
    if (listed.length !== 1 || listed[0]!.metadata?.["label"] !== "first") {
      throw new Error("blob listing wrong");
    }
    await host.blobs.delete(key);
    if ((await host.blobs.get(key)) !== null) throw new Error("blob delete failed");
  });
}

/** Service names the contract suite exercises. */
export const CONTRACT_SERVICES: ServiceName[] = ["sidecar"];
