import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotifyConfigError, NotifyWebhook, hmacSha256Hex } from "./notify";

const SECRET_KEY = Buffer.alloc(32, 7);

interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}

function recorder(behavior?: (call: number) => Response | Error) {
  const requests: RecordedRequest[] = [];
  let calls = 0;
  const fetchImpl = async (request: Request): Promise<Response> => {
    calls += 1;
    requests.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    const outcome = behavior?.(calls);
    if (outcome instanceof Error) throw outcome;
    return outcome ?? new Response("ok", { status: 200 });
  };
  return { requests, fetchImpl, calls: () => calls };
}

function makeNotify(fetchImpl?: (request: Request) => Promise<Response>) {
  const dataDir = mkdtempSync(join(tmpdir(), "veltab-notify-"));
  const notify = new NotifyWebhook({
    dataDir,
    secretKey: SECRET_KEY,
    fetchImpl,
    sleepImpl: async () => {},
    nowIso: () => "2026-12-23T00:00:00.000Z",
  });
  return { notify, dataDir };
}

describe("NotifyWebhook settings", () => {
  test("defaults: no URL, secret unset, enabled, all events", () => {
    const { notify } = makeNotify();
    expect(notify.view()).toEqual({
      notifyWebhookUrl: null,
      notifyWebhookConfigured: false,
      notifyWebhookEnabled: true,
      notifyWebhookEvents: null,
      notifyWebhookSecretUnreadable: false,
    });
  });

  test("update validates URL, secret length and event names", () => {
    const { notify } = makeNotify();
    expect(() => notify.update({ notifyWebhookUrl: "not a url" })).toThrow(NotifyConfigError);
    expect(() => notify.update({ notifyWebhookUrl: "ftp://example.com/hook" })).toThrow(
      "must be an http(s) URL",
    );
    expect(() => notify.update({ notifyWebhookSecret: "short" })).toThrow("8-256");
    expect(() => notify.update({ notifyWebhookEvents: ["profile_started", "bogus"] })).toThrow(
      "subset of",
    );
    const view = notify.update({
      notifyWebhookUrl: "http://192.168.1.10:9000/hook",
      notifyWebhookSecret: "a-very-secret-value",
      notifyWebhookEvents: ["profile_started"],
    });
    expect(view.notifyWebhookUrl).toBe("http://192.168.1.10:9000/hook");
    expect(view.notifyWebhookConfigured).toBe(true);
    expect(view.notifyWebhookEvents).toEqual(["profile_started"]);
  });

  test("secret is sealed at rest and never exposed by the view", () => {
    const { notify, dataDir } = makeNotify();
    notify.update({
      notifyWebhookUrl: "https://example.com/hook",
      notifyWebhookSecret: "plain-text-secret",
    });
    const raw = readFileSync(join(dataDir, "notify-settings.json"), "utf8");
    expect(raw).not.toContain("plain-text-secret");
    expect(JSON.stringify(notify.view())).not.toContain("plain-text-secret");
    // A fresh instance over the same data dir sees the same settings.
    const reopened = new NotifyWebhook({
      dataDir,
      secretKey: SECRET_KEY,
      sleepImpl: async () => {},
    });
    expect(reopened.view().notifyWebhookConfigured).toBe(true);
    expect(reopened.view().notifyWebhookUrl).toBe("https://example.com/hook");
  });
});

describe("NotifyWebhook delivery", () => {
  test("payload and headers match the cloud shape; signature verifies", async () => {
    const { requests, fetchImpl } = recorder();
    const { notify } = makeNotify(fetchImpl);
    notify.update({
      notifyWebhookUrl: "https://example.com/hook",
      notifyWebhookSecret: "signing-secret-1",
    });
    const delivery = await notify.fire("profile_started", { id: "p1", displayName: "Shop 1" });
    expect(delivery?.status).toBe("delivered");
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.method).toBe("POST");
    expect(JSON.parse(request.body)).toEqual({
      source: "veltab",
      event: "profile_started",
      profile: { id: "p1", name: "Shop 1" },
      at: "2026-12-23T00:00:00.000Z",
    });
    expect(request.headers.get("x-veltab-event")).toBe("profile_started");
    const timestamp = request.headers.get("x-veltab-timestamp")!;
    const expected =
      "sha256=" +
      createHmac("sha256", "signing-secret-1").update(`${timestamp}.${request.body}`).digest("hex");
    expect(request.headers.get("x-veltab-signature")).toBe(expected);
    expect(hmacSha256Hex("signing-secret-1", `${timestamp}.${request.body}`)).toBe(
      expected.slice("sha256=".length),
    );
  });

  test("no secret configured: no signature header", async () => {
    const { requests, fetchImpl } = recorder();
    const { notify } = makeNotify(fetchImpl);
    notify.update({ notifyWebhookUrl: "https://example.com/hook" });
    await notify.fire("profile_stopped", { id: "p1", displayName: "Shop 1" });
    expect(requests[0]!.headers.get("x-veltab-signature")).toBeNull();
  });

  test("disabled or unsubscribed events are not delivered", async () => {
    const { requests, fetchImpl } = recorder();
    const { notify } = makeNotify(fetchImpl);
    notify.update({
      notifyWebhookUrl: "https://example.com/hook",
      notifyWebhookEvents: ["profile_started"],
    });
    expect(await notify.fire("profile_stopped", { id: "p", displayName: "x" })).toBeNull();
    notify.update({ notifyWebhookEnabled: false });
    expect(await notify.fire("profile_started", { id: "p", displayName: "x" })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  test("retries twice then succeeds; the delivery is recorded", async () => {
    const { fetchImpl, calls } = recorder((call) =>
      call < 3 ? new Error("connection refused") : new Response("ok", { status: 204 }),
    );
    const { notify } = makeNotify(fetchImpl);
    notify.update({ notifyWebhookUrl: "https://example.com/hook" });
    const delivery = await notify.fire("profile_started", { id: "p1", displayName: "Shop" });
    expect(calls()).toBe(3);
    expect(delivery?.status).toBe("delivered");
    expect(delivery?.attempts).toBe(3);
    expect(delivery?.statusCode).toBe(204);
    const recorded = notify.recentDeliveries(10);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ event: "profile_started", status: "delivered" });
  });

  test("persistent failure records a failed delivery after 3 attempts", async () => {
    const { fetchImpl, calls } = recorder(() => new Error("socket hang up"));
    const { notify } = makeNotify(fetchImpl);
    notify.update({ notifyWebhookUrl: "https://example.com/hook" });
    const delivery = await notify.fire("profile_stopped", null);
    expect(calls()).toBe(3);
    expect(delivery?.status).toBe("failed");
    expect(delivery?.error).toContain("socket hang up");
    expect(notify.recentDeliveries(10)[0]?.status).toBe("failed");
  });

  test("test() requires a URL, then delivers the test event even while disabled", async () => {
    const { requests, fetchImpl } = recorder();
    const { notify } = makeNotify(fetchImpl);
    await expect(notify.test()).rejects.toMatchObject({
      status: "FAILED_PRECONDITION",
      reason: "NOTIFY_NOT_CONFIGURED",
    });
    notify.update({ notifyWebhookUrl: "https://example.com/hook", notifyWebhookEnabled: false });
    const delivery = await notify.test();
    expect(delivery.event).toBe("test");
    expect(JSON.parse(requests[0]!.body).profile).toBeNull();
  });

  test("a secret sealed under the legacy key migrates to the current key", async () => {
    const legacyKey = Buffer.alloc(32, 3);
    const currentKey = Buffer.alloc(32, 9);
    const dataDir = mkdtempSync(join(tmpdir(), "veltab-notify-"));
    const before = new NotifyWebhook({
      dataDir,
      secretKey: legacyKey,
      fetchImpl: recorder().fetchImpl,
      sleepImpl: async () => {},
      nowIso: () => "2026-12-23T00:00:00.000Z",
    });
    before.update({
      notifyWebhookUrl: "https://example.com/hook",
      notifyWebhookSecret: "a-very-secret-value",
    });

    const { requests, fetchImpl } = recorder();
    const after = new NotifyWebhook({
      dataDir,
      secretKey: currentKey,
      legacySecretKey: legacyKey,
      fetchImpl,
      sleepImpl: async () => {},
      nowIso: () => "2026-12-23T00:00:00.000Z",
    });
    expect(after.view().notifyWebhookConfigured).toBe(true);
    expect(after.view().notifyWebhookSecretUnreadable).toBe(false);
    // The migrated secret still signs with the original plaintext.
    await after.fire("profile_started", { id: "p1", displayName: "Shop" });
    const request = requests[0]!;
    const timestamp = request.headers.get("x-veltab-timestamp")!;
    const expected =
      "sha256=" +
      createHmac("sha256", "a-very-secret-value")
        .update(`${timestamp}.${request.body}`)
        .digest("hex");
    expect(request.headers.get("x-veltab-signature")).toBe(expected);
    // And the on-disk value now opens under the current key alone.
    const reopened = new NotifyWebhook({
      dataDir,
      secretKey: currentKey,
      fetchImpl,
      sleepImpl: async () => {},
    });
    expect(reopened.view().notifyWebhookSecretUnreadable).toBe(false);
  });

  test("an orphan secret is flagged and deliveries are refused, never unsigned", async () => {
    const oldKey = Buffer.alloc(32, 3);
    const newKey = Buffer.alloc(32, 9);
    const dataDir = mkdtempSync(join(tmpdir(), "veltab-notify-"));
    const before = new NotifyWebhook({
      dataDir,
      secretKey: oldKey,
      fetchImpl: recorder().fetchImpl,
      sleepImpl: async () => {},
    });
    before.update({
      notifyWebhookUrl: "https://example.com/hook",
      notifyWebhookSecret: "a-very-secret-value",
    });

    const { requests, fetchImpl, calls } = recorder();
    const after = new NotifyWebhook({
      dataDir,
      secretKey: newKey,
      fetchImpl,
      sleepImpl: async () => {},
      nowIso: () => "2026-12-23T00:00:00.000Z",
    });
    expect(after.view().notifyWebhookConfigured).toBe(true);
    expect(after.view().notifyWebhookSecretUnreadable).toBe(true);
    const delivery = await after.test();
    expect(delivery.status).toBe("failed");
    expect(delivery.error).toContain("cannot be decrypted");
    expect(calls()).toBe(0);
    expect(requests.length).toBe(0);
    // The refusal is in the delivery log for the admin to see.
    const logged = after.recentDeliveries(5);
    expect(logged[0]?.error).toContain("cannot be decrypted");
    // Generating a fresh secret clears the orphan state.
    const { view } = after.generateSecret();
    expect(view.notifyWebhookSecretUnreadable).toBe(false);
  });

  test("generateSecret returns the secret once and signs with it afterwards", async () => {
    const { requests, fetchImpl } = recorder();
    const { notify } = makeNotify(fetchImpl);
    notify.update({ notifyWebhookUrl: "https://example.com/hook" });
    const { secret, view } = notify.generateSecret();
    expect(secret.length).toBeGreaterThanOrEqual(8);
    expect(view.notifyWebhookConfigured).toBe(true);
    expect(JSON.stringify(view)).not.toContain(secret);
    await notify.fire("profile_started", { id: "p1", displayName: "Shop" });
    const request = requests[0]!;
    const timestamp = request.headers.get("x-veltab-timestamp")!;
    const expected =
      "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${request.body}`).digest("hex");
    expect(request.headers.get("x-veltab-signature")).toBe(expected);
  });
});
