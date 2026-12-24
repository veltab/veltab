/**
 * Notify webhook: the self-hosted delivery engine for browser
 * lifecycle events, at parity with the cloud's notify() —
 * same payload {source,event,profile,at}, same headers
 * (x-veltab-event, x-veltab-timestamp) and the same signature
 * scheme: x-veltab-signature: sha256=<hmac-sha256(secret,
 * "<ts>.<body>")>, 10s per-attempt timeout, redirect: manual.
 *
 * Deliberate self-hosted differences (single-admin box, no
 * multi-tenant SSRF surface):
 * - The URL may be http or a private/LAN address: the primary
 *   use is posting to the operator's own systems. The cloud
 *   requires a public https URL.
 * - Delivery adds what the cloud does not keep: bounded retries
 *   (3 attempts, 1s/5s backoff) and an append-only delivery log
 *   (notify-deliveries.jsonl, newest last) readable over the API.
 * - Extra settings: an enable switch and an event subscription
 *   list (null = every event).
 *
 * The signing secret is encrypted at rest (AES-256-GCM under a
 * data-dir key file, see notify-key.ts) and never leaves the
 * server: settings reads expose only notifyWebhookConfigured.
 * It is shown exactly once — in the response of the generate
 * call that rotates it.
 *
 * Secrets sealed before the data-dir key existed sit under the
 * old credential-derived key; the constructor migrates them
 * transparently when that legacy key is supplied. A stored
 * secret that no key can open (credentials rotated before the
 * migration ran) is an orphan: the constructor logs it, the
 * settings view flags it (notifyWebhookSecretUnreadable), and
 * deliveries are refused — a configured secret is never silently
 * dropped to unsigned sends.
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

export const NOTIFY_EVENTS = [
  "profile_started",
  "profile_stopped",
  "lease_force_acquired",
  "test",
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1_000, 5_000];
const ATTEMPT_TIMEOUT_MS = 10_000;
const DELIVERIES_ROTATE_BYTES = 10 << 20;

/** A settings/test failure with its AIP-193 wire status. */
export class NotifyConfigError extends Error {
  constructor(
    readonly status: "INVALID_ARGUMENT" | "FAILED_PRECONDITION",
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "NotifyConfigError";
  }
}

/** The settings shape API responses carry (never the secret). */
export interface NotifySettingsView {
  notifyWebhookUrl: string | null;
  notifyWebhookConfigured: boolean;
  notifyWebhookEnabled: boolean;
  /** Subscribed events; null = every event. */
  notifyWebhookEvents: string[] | null;
  /**
   * A secret is stored but no sealing key can decrypt it
   * (server credentials rotated before the data-dir key
   * migration). Deliveries are refused until a new secret is
   * set; the notifications page shows a regenerate notice.
   */
  notifyWebhookSecretUnreadable: boolean;
}

export interface NotifySettingsPatch {
  notifyWebhookUrl?: string | null;
  notifyWebhookSecret?: string | null;
  notifyWebhookEnabled?: boolean;
  notifyWebhookEvents?: string[] | null;
}

export interface NotifyDelivery {
  id: string;
  at: string;
  event: string;
  url: string;
  status: "delivered" | "failed";
  attempts: number;
  statusCode: number | null;
  error: string | null;
}

interface StoredSettings {
  url: string | null;
  /** AES-256-GCM sealed secret ("v1.<iv>.<tag>.<cipher>", base64url). */
  secret: string | null;
  enabled: boolean;
  events: string[] | null;
}

export interface NotifyWebhookDeps {
  dataDir: string;
  /** 32-byte key sealing the signing secret at rest. */
  secretKey: Buffer;
  /**
   * The credential-derived key secrets were sealed under
   * before the data-dir key existed. Tried once at startup to
   * re-seal (migrate) a stored secret under secretKey.
   */
  legacySecretKey?: Buffer;
  /** Outbound fetch (tests inject a recorder). */
  fetchImpl?: (request: Request) => Promise<Response>;
  /** Retry backoff timer (tests inject a no-op). */
  sleepImpl?: (ms: number) => Promise<void>;
  nowIso?: () => string;
}

export class NotifyWebhook {
  private readonly settingsPath: string;
  private readonly deliveriesPath: string;
  private readonly fetchImpl: (request: Request) => Promise<Response>;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly nowIso: () => string;
  private settings: StoredSettings;
  /** Stored secret exists but no key opens it (see header). */
  private secretUnreadable: boolean;

  constructor(private readonly deps: NotifyWebhookDeps) {
    mkdirSync(deps.dataDir, { recursive: true });
    this.settingsPath = join(deps.dataDir, "notify-settings.json");
    this.deliveriesPath = join(deps.dataDir, "notify-deliveries.jsonl");
    this.fetchImpl = deps.fetchImpl ?? ((request) => fetch(request));
    this.sleepImpl = deps.sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowIso = deps.nowIso ?? (() => new Date().toISOString());
    this.settings = this.load();
    this.secretUnreadable = this.reconcileSealedSecret();
  }

  view(): NotifySettingsView {
    return {
      notifyWebhookUrl: this.settings.url,
      notifyWebhookConfigured: Boolean(this.settings.secret),
      notifyWebhookEnabled: this.settings.enabled,
      notifyWebhookEvents: this.settings.events,
      notifyWebhookSecretUnreadable: this.secretUnreadable,
    };
  }

  /**
   * Startup check on the stored secret: migrate it off the
   * legacy credential-derived key when that is what seals it;
   * flag (and log) the orphan state when no key opens it.
   * Returns the orphan flag.
   */
  private reconcileSealedSecret(): boolean {
    const sealed = this.settings.secret;
    if (!sealed) return false;
    if (this.unseal(sealed) !== null) return false;
    if (this.deps.legacySecretKey) {
      const plain = this.unsealWith(this.deps.legacySecretKey, sealed);
      if (plain !== null) {
        this.settings = { ...this.settings, secret: this.seal(plain) };
        this.save();
        console.log(
          "veltab: notify webhook secret re-sealed under the data-dir key" +
            " (credential-derived sealing key retired)",
        );
        return false;
      }
    }
    console.error(
      "veltab: the stored notify webhook signing secret cannot be decrypted" +
        " — it was sealed under server credentials that have changed." +
        " Webhook deliveries are refused (never sent unsigned) until a new" +
        " secret is generated on the notifications page.",
    );
    return true;
  }

  /** Apply a settings patch (cloud validation rules); returns the new view. */
  update(patch: NotifySettingsPatch): NotifySettingsView {
    const next = { ...this.settings };
    if (patch.notifyWebhookUrl !== undefined) {
      next.url = validNotifyWebhookUrl(patch.notifyWebhookUrl);
    }
    if (patch.notifyWebhookSecret !== undefined) {
      if (
        patch.notifyWebhookSecret !== null &&
        (typeof patch.notifyWebhookSecret !== "string" ||
          patch.notifyWebhookSecret.length < 8 ||
          patch.notifyWebhookSecret.length > 256)
      ) {
        throw new NotifyConfigError(
          "INVALID_ARGUMENT",
          "notifyWebhookSecret must be 8-256 characters or null.",
        );
      }
      next.secret = patch.notifyWebhookSecret ? this.seal(patch.notifyWebhookSecret) : null;
      // A fresh secret is sealed under the current key (and a
      // cleared secret is gone): either way the orphan is over.
      this.secretUnreadable = false;
    }
    if (patch.notifyWebhookEnabled !== undefined) {
      if (typeof patch.notifyWebhookEnabled !== "boolean") {
        throw new NotifyConfigError("INVALID_ARGUMENT", "notifyWebhookEnabled must be a boolean.");
      }
      next.enabled = patch.notifyWebhookEnabled;
    }
    if (patch.notifyWebhookEvents !== undefined) {
      if (patch.notifyWebhookEvents !== null) {
        if (
          !Array.isArray(patch.notifyWebhookEvents) ||
          patch.notifyWebhookEvents.some(
            (event) => !(NOTIFY_EVENTS as readonly string[]).includes(event),
          )
        ) {
          throw new NotifyConfigError(
            "INVALID_ARGUMENT",
            `notifyWebhookEvents must be a subset of: ${NOTIFY_EVENTS.join(", ")}, or null.`,
          );
        }
        next.events = [...new Set(patch.notifyWebhookEvents)];
      } else {
        next.events = null;
      }
    }
    this.settings = next;
    this.save();
    return this.view();
  }

  /**
   * Rotate in a freshly generated signing secret. The plaintext
   * is returned exactly once, in this call's result; afterwards
   * only notifyWebhookConfigured is visible.
   */
  generateSecret(): { secret: string; view: NotifySettingsView } {
    const secret = randomBytes(32).toString("base64url");
    this.settings = { ...this.settings, secret: this.seal(secret) };
    this.secretUnreadable = false;
    this.save();
    return { secret, view: this.view() };
  }

  /**
   * Fire one event if configured, enabled and subscribed. Never
   * throws: failures land in the delivery log instead of the
   * caller's flow (the gateway calls this fire-and-forget).
   */
  async fire(
    event: NotifyEvent,
    profile: { id: string; displayName: string } | null,
  ): Promise<NotifyDelivery | null> {
    const { url, enabled, events } = this.settings;
    if (!url || !enabled) return null;
    if (events !== null && !events.includes(event)) return null;
    return this.deliver(event, profile);
  }

  /** Send the "test" event now (bypasses the enable switch). */
  async test(): Promise<NotifyDelivery> {
    if (!this.settings.url) {
      throw new NotifyConfigError(
        "FAILED_PRECONDITION",
        "Set a notify webhook URL first.",
        "NOTIFY_NOT_CONFIGURED",
      );
    }
    const delivery = await this.deliver("test", null);
    if (!delivery) {
      throw new NotifyConfigError("FAILED_PRECONDITION", "Notify webhook delivery failed.");
    }
    return delivery;
  }

  /** Recent delivery records, newest first. */
  recentDeliveries(limit: number): NotifyDelivery[] {
    if (!existsSync(this.deliveriesPath)) return [];
    const size = statSync(this.deliveriesPath).size;
    const start = Math.max(0, size - 256 * 1024);
    const buffer = Buffer.alloc(size - start);
    const fd = openSync(this.deliveriesPath, "r");
    try {
      let offset = 0;
      while (offset < buffer.length) {
        offset += readSync(fd, buffer, offset, buffer.length - offset, start + offset);
      }
    } finally {
      closeSync(fd);
    }
    const rows: NotifyDelivery[] = [];
    for (const line of buffer.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line) as NotifyDelivery);
      } catch {
        // Torn tail line after rotation: skip.
      }
    }
    return rows.slice(-limit).reverse();
  }

  private async deliver(
    event: NotifyEvent,
    profile: { id: string; displayName: string } | null,
  ): Promise<NotifyDelivery | null> {
    const url = this.settings.url;
    if (!url) return null;
    const body = JSON.stringify({
      source: "veltab",
      event,
      profile: profile ? { id: profile.id, name: profile.displayName } : null,
      at: this.nowIso(),
    });
    const secret = this.settings.secret ? this.unseal(this.settings.secret) : null;
    if (this.settings.secret && secret === null) {
      // A secret is configured but unreadable: sending unsigned
      // would silently break every receiver that verifies the
      // signature. Refuse, and leave the reason in the log.
      const delivery: NotifyDelivery = {
        id: randomUUID(),
        at: this.nowIso(),
        event,
        url,
        status: "failed",
        attempts: 0,
        statusCode: null,
        error:
          "signing secret cannot be decrypted (server credentials changed);" +
          " generate a new secret on the notifications page",
      };
      this.recordDelivery(delivery);
      console.error("notify webhook refused", event, delivery.error);
      return delivery;
    }
    let statusCode: number | null = null;
    let error: string | null = null;
    let attempts = 0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      attempts = attempt;
      // The signature timestamp is minted per attempt so a retry
      // never carries a stale timestamp.
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "x-veltab-event": event,
        "x-veltab-timestamp": timestamp,
      };
      if (secret) {
        headers["x-veltab-signature"] = "sha256=" + hmacSha256Hex(secret, `${timestamp}.${body}`);
      }
      try {
        const response = await this.fetchImpl(
          new Request(url, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
          }),
        );
        statusCode = response.status;
        error = null;
        break;
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        if (attempt < MAX_ATTEMPTS) {
          await this.sleepImpl(RETRY_DELAYS_MS[attempt - 1]!);
        }
      }
    }
    const delivery: NotifyDelivery = {
      id: randomUUID(),
      at: this.nowIso(),
      event,
      url,
      status: error === null ? "delivered" : "failed",
      attempts,
      statusCode,
      error,
    };
    this.recordDelivery(delivery);
    if (error !== null) {
      console.error("notify webhook failed", event, error);
    }
    return delivery;
  }

  private recordDelivery(delivery: NotifyDelivery): void {
    try {
      if (
        existsSync(this.deliveriesPath) &&
        statSync(this.deliveriesPath).size > DELIVERIES_ROTATE_BYTES
      ) {
        renameSync(this.deliveriesPath, `${this.deliveriesPath}.1`);
      }
      appendFileSync(this.deliveriesPath, `${JSON.stringify(delivery)}\n`);
    } catch {
      // The delivery log is best-effort; never fail the caller.
    }
  }

  private load(): StoredSettings {
    const fallback: StoredSettings = { url: null, secret: null, enabled: true, events: null };
    if (!existsSync(this.settingsPath)) return fallback;
    try {
      const parsed = JSON.parse(readFileText(this.settingsPath)) as Partial<StoredSettings>;
      return {
        url: typeof parsed.url === "string" ? parsed.url : null,
        secret: typeof parsed.secret === "string" ? parsed.secret : null,
        enabled: parsed.enabled !== false,
        events: Array.isArray(parsed.events) ? parsed.events : null,
      };
    } catch {
      return fallback;
    }
  }

  private save(): void {
    const tmp = `${this.settingsPath}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, Buffer.from(JSON.stringify(this.settings, null, 2), "utf8"));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.settingsPath);
  }

  private seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.deps.secretKey, iv);
    const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${data.toString("base64url")}`;
  }

  /** Plaintext secret under the current key, or null when it no longer opens. */
  private unseal(sealed: string): string | null {
    return this.unsealWith(this.deps.secretKey, sealed);
  }

  /** Plaintext secret under an explicit key, or null when it does not open. */
  private unsealWith(key: Buffer, sealed: string): string | null {
    try {
      const [version, iv, tag, data] = sealed.split(".");
      if (version !== "v1" || !iv || !tag || !data) return null;
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(data, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      // Sealed under different key material (e.g. credentials
      // rotated before the data-dir key migration): the caller
      // decides — startup migration, orphan flag, or refusal.
      return null;
    }
  }
}

/** HMAC-SHA256 hex digest — the cloud's signature encoding. */
export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * URL rule: any valid http/https URL up to 2048 chars, or null.
 * (The cloud additionally requires a public https host; that
 * rule guards a multi-tenant service against SSRF and does not
 * apply to a single-admin box posting to its own LAN.)
 */
export function validNotifyWebhookUrl(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) {
    throw new NotifyConfigError(
      "INVALID_ARGUMENT",
      "notifyWebhookUrl must be an http(s) URL or null.",
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new NotifyConfigError("INVALID_ARGUMENT", "notifyWebhookUrl must be a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new NotifyConfigError(
      "INVALID_ARGUMENT",
      "notifyWebhookUrl must be an http(s) URL or null.",
    );
  }
  return value;
}

function readFileText(path: string): string {
  const size = statSync(path).size;
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, "r");
  try {
    let offset = 0;
    while (offset < size) {
      offset += readSync(fd, buffer, offset, size - offset, offset);
    }
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}
