import { describe, expect, test } from "bun:test";
import type { AuditLog, Clock, GeoProbe, ProfileRepo } from "../src/ports";
import { DefaultBrowserService } from "../src/service";
import { createFakeHost } from "@veltab/host";
import type { ProfileRecord } from "../src/model";

class MemRepo implements ProfileRepo {
  readonly records = new Map<string, ProfileRecord>();
  async add(profile: ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async get(id: string) {
    return this.records.get(id) ?? null;
  }
  async list() {
    return [...this.records.values()];
  }
  async update(profile: ProfileRecord) {
    this.records.set(profile.id, profile);
  }
  async remove(id: string) {
    this.records.delete(id);
  }
  async byName(name: string) {
    return [...this.records.values()].find((r) => r.displayName === name) ?? null;
  }
}

const fakeGeo: GeoProbe = {
  async detect() {
    return { ip: "203.0.113.9", timezone: "Europe/Paris", language: "fr-FR" };
  },
  async assertProxyAllowed() {},
};

function makeClock(): Clock {
  let n = 0;
  return {
    now: () => Date.now(),
    iso: () => new Date().toISOString(),
    randomId: () => `id${++n}${Math.random().toString(36).slice(2, 8)}`,
    randomToken: (bytes: number) => "t".repeat(bytes),
  };
}

function makeService() {
  return new DefaultBrowserService({
    host: createFakeHost(),
    repo: new MemRepo(),
    geo: fakeGeo,
    audit: {
      async record() {},
      async recent() {
        return [];
      },
    } satisfies AuditLog,
    clock: makeClock(),
    defaultEngine: "chromium",
    defaultIdleStopMinutes: 30,
  });
}

const URI = "socks5://alice:secret@proxy.example.com:1080";

describe("profile proxyId binding (service)", () => {
  test("create records the binding alongside the resolved URI", async () => {
    const service = makeService();
    const record = await service.create({
      displayName: "bound",
      timezone: "UTC",
      language: "en-US",
      proxyUri: URI,
      proxyId: "prx_1",
    });
    expect(record.proxyId).toBe("prx_1");
    expect(record.proxyUri).toBe(URI);
  });

  test("create without proxyId leaves the binding null", async () => {
    const service = makeService();
    const record = await service.create({
      displayName: "plain",
      timezone: "UTC",
      language: "en-US",
      proxyUri: URI,
    });
    expect(record.proxyId).toBeNull();
  });

  test("a direct proxyUri update detaches the binding", async () => {
    const service = makeService();
    const record = await service.create({
      displayName: "detach",
      timezone: "UTC",
      language: "en-US",
      proxyUri: URI,
      proxyId: "prx_1",
    });
    const updated = await service.update(record.id, {
      proxyUri: "http://198.51.100.7:8080",
    });
    expect(updated.proxyUri).toBe("http://198.51.100.7:8080");
    expect(updated.proxyId).toBeNull();
  });

  test("an explicit proxyId in the same patch wins (bind/unbind channel)", async () => {
    const service = makeService();
    const record = await service.create({
      displayName: "bind",
      timezone: "UTC",
      language: "en-US",
    });
    const bound = await service.update(record.id, {
      proxyUri: URI,
      proxyId: "prx_9",
    });
    expect(bound.proxyId).toBe("prx_9");
    expect(bound.proxyUri).toBe(URI);
    const unbound = await service.update(record.id, {
      proxyUri: null,
      proxyId: null,
    });
    expect(unbound.proxyId).toBeNull();
    expect(unbound.proxyUri).toBeNull();
  });

  test("clone keeps the binding (several browsers may share one proxy)", async () => {
    const service = makeService();
    const record = await service.create({
      displayName: "source",
      timezone: "UTC",
      language: "en-US",
      proxyUri: URI,
      proxyId: "prx_1",
    });
    const clone = await service.clone(record.id, "copy");
    expect(clone.proxyId).toBe("prx_1");
    expect(clone.proxyUri).toBe(URI);
  });
});
