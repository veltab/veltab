/**
 * The secure store (credential vault) domain service, shared by
 * both editions. All domain rules live here once — validation,
 * the agent-use ask gate, reveal auditing — so the REST routes
 * and the MCP tools can never drift apart; editions supply only
 * storage, the master key, profile existence, and the audit
 * sink. The wire shape matches the cloud edition's vault API
 * (ADR-0032/0034 there) exactly.
 *
 * Secrets exist only inside the sealed payload (vault-crypto);
 * records at rest and list/get responses carry metadata only.
 * The password leaves the service solely through `reveal`,
 * which always writes an audit row.
 */

import { ApiError } from "./errors";
import { openVaultPayload, sealVaultPayload, vaultUnavailable } from "./vault-crypto";
import { normalizeTotpSecret, totpAt } from "./vault-totp";

export type AgentPermission = "auto" | "ask";
export type VaultCategory = "ecommerce" | "payment" | "social" | "general";

const CATEGORIES: readonly VaultCategory[] = ["ecommerce", "payment", "social", "general"];

const SITE_MAX = 200;
const USERNAME_MAX = 200;
const DISPLAY_NAME_MAX = 100;
const PASSWORD_MAX = 1024;
const NOTE_MAX = 2000;
const LIST_MAX = 200;

/** One entry as the edition store persists it — ciphertext only. */
export interface VaultEntryRecord {
  id: string;
  site: string;
  username: string;
  displayName: string | null;
  category: VaultCategory;
  agentPermission: AgentPermission;
  /** Browsers this credential is linked to (may be empty). */
  profileIds: string[];
  /** Primary linked browser (first of profileIds), kept for parity. */
  profileId: string | null;
  totpConfigured: boolean;
  sealedPayload: string;
  createdAt: string;
  updatedAt: string;
}

/** Edition storage port: whole-row CRUD over sealed records. */
export interface VaultStore {
  list(): Promise<VaultEntryRecord[]>;
  get(id: string): Promise<VaultEntryRecord | null>;
  add(record: VaultEntryRecord): Promise<void>;
  update(record: VaultEntryRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Who is calling, in edition-neutral terms. */
export interface VaultCaller {
  actor: string;
  /** False for read-only (viewer) principals. */
  canOperate: boolean;
  /**
   * True for agent-channel callers (API keys, MCP). "ask"
   * entries refuse these callers on reveal/totp — approval is
   * the owner flipping the entry to "auto" in the console.
   */
  viaApiKey: boolean;
}

export interface VaultAuditSink {
  record(entry: { actor: string; action: string; detail?: string | null }): Promise<void>;
}

export interface VaultServiceDeps {
  store: VaultStore;
  /** The parsed master key, or null when the store is unavailable. */
  masterKey(): Uint8Array | null;
  /** Linked browsers must exist in the caller's browser set. */
  profileExists(id: string): Promise<boolean>;
  audit?: VaultAuditSink;
  now?(): Date;
  newId?(): string;
}

/** Public resource shape: metadata only, never a secret. */
export interface VaultEntryResource {
  name: string;
  id: string;
  site: string;
  username: string;
  displayName: string | null;
  category: VaultCategory;
  agentPermission: AgentPermission;
  profileId: string | null;
  profileIds: string[];
  totpConfigured: boolean;
  note?: string;
  createTime: string;
  updateTime: string;
}

interface VaultSecretPayload {
  password: string;
  note: string;
  totpSecret: string;
}

function invalidField(message: string): ApiError {
  return new ApiError("INVALID_ARGUMENT", message);
}

function validSite(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > SITE_MAX) {
    throw invalidField(`site must be 1-${SITE_MAX} characters.`);
  }
  return value.trim();
}

function validUsername(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > USERNAME_MAX) {
    throw invalidField(`username must be 1-${USERNAME_MAX} characters.`);
  }
  return value.trim();
}

/**
 * Optional human label. Absent or blank means "no label" —
 * clients fall back to the site. Null clears it.
 */
function validDisplayName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > DISPLAY_NAME_MAX) {
    throw invalidField(`displayName must be at most ${DISPLAY_NAME_MAX} characters.`);
  }
  return value.trim() || null;
}

function validAgentPermission(value: unknown): AgentPermission {
  if (value === undefined || value === null) return "auto";
  if (value === "auto" || value === "ask") return value;
  throw invalidField('agentPermission must be "auto" or "ask".');
}

function validCategory(value: unknown): VaultCategory {
  if (value === undefined || value === null || value === "") return "general";
  if (typeof value === "string" && CATEGORIES.includes(value as VaultCategory)) {
    return value as VaultCategory;
  }
  throw invalidField(`category must be one of: ${CATEGORIES.join(", ")}.`);
}

function validPassword(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > PASSWORD_MAX) {
    throw invalidField(`password must be 1-${PASSWORD_MAX} characters.`);
  }
  return value;
}

function validNote(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > NOTE_MAX) {
    throw invalidField(`note must be at most ${NOTE_MAX} characters.`);
  }
  return value;
}

function validTotpSecret(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  try {
    return normalizeTotpSecret(value) ?? "";
  } catch (error) {
    throw invalidField(error instanceof Error ? error.message : "totpSecret is invalid.");
  }
}

export class VaultService {
  constructor(private readonly deps: VaultServiceDeps) {}

  private masterKey(): Uint8Array {
    const key = this.deps.masterKey();
    if (!key) throw vaultUnavailable();
    return key;
  }

  private requireOperate(caller: VaultCaller): void {
    if (!caller.canOperate) {
      throw new ApiError("PERMISSION_DENIED", "viewer role cannot operate", "VIEWER_READ_ONLY");
    }
  }

  private async audit(
    caller: VaultCaller,
    action: string,
    record: VaultEntryRecord,
    extra?: Record<string, string>,
  ): Promise<void> {
    if (!this.deps.audit) return;
    await this.deps.audit.record({
      actor: caller.actor,
      action,
      detail: JSON.stringify({
        entryId: record.id,
        site: record.site,
        ...(record.profileId ? { profileId: record.profileId } : {}),
        ...extra,
      }),
    });
  }

  private async requireEntry(id: string): Promise<VaultEntryRecord> {
    const record = await this.deps.store.get(id);
    if (!record) {
      throw new ApiError("NOT_FOUND", "secure store entry not found", "VAULT_ENTRY_NOT_FOUND");
    }
    return record;
  }

  private async unseal(key: Uint8Array, record: VaultEntryRecord): Promise<VaultSecretPayload> {
    try {
      const parsed = JSON.parse(
        await openVaultPayload(key, record.sealedPayload),
      ) as Partial<VaultSecretPayload>;
      return {
        password: typeof parsed.password === "string" ? parsed.password : "",
        note: typeof parsed.note === "string" ? parsed.note : "",
        totpSecret: typeof parsed.totpSecret === "string" ? parsed.totpSecret : "",
      };
    } catch {
      throw new ApiError(
        "INTERNAL",
        "Secure store entry could not be decrypted. The master key may have changed.",
      );
    }
  }

  /** Linked browsers must exist. */
  private async validProfileIds(value: unknown): Promise<string[]> {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 80) {
      throw invalidField("profileIds must be an array of at most 80 profile ids.");
    }
    const ids = [
      ...new Set(
        value.map((id) => {
          if (typeof id !== "string" || !id) {
            throw invalidField("profileIds must be an array of profile ids.");
          }
          return id;
        }),
      ),
    ];
    for (const id of ids) {
      if (!(await this.deps.profileExists(id))) {
        throw invalidField("profileIds does not match one of your browsers.");
      }
    }
    return ids;
  }

  private resource(record: VaultEntryRecord, note?: string): VaultEntryResource {
    return {
      name: `vaultEntries/${record.id}`,
      id: record.id,
      site: record.site,
      username: record.username,
      displayName: record.displayName ?? null,
      category: record.category ?? "general",
      agentPermission: record.agentPermission,
      profileId: record.profileId ?? record.profileIds[0] ?? null,
      profileIds: record.profileIds,
      totpConfigured: record.totpConfigured,
      ...(note !== undefined ? { note } : {}),
      createTime: record.createdAt,
      updateTime: record.updatedAt,
    };
  }

  async create(caller: VaultCaller, body: Record<string, unknown>): Promise<VaultEntryResource> {
    this.requireOperate(caller);
    const key = this.masterKey();
    const site = validSite(body["site"]);
    const username = validUsername(body["username"]);
    const displayName = validDisplayName(body["displayName"]);
    const category = validCategory(body["category"]);
    const agentPermission = validAgentPermission(body["agentPermission"]);
    const password = validPassword(body["password"]);
    const note = validNote(body["note"]);
    const totpSecret = validTotpSecret(body["totpSecret"]);
    let profileIds: string[];
    if (body["profileIds"] !== undefined) {
      profileIds = await this.validProfileIds(body["profileIds"]);
    } else {
      profileIds = await this.validProfileIds(
        body["profileId"] === undefined || body["profileId"] === null
          ? []
          : [body["profileId"]],
      );
    }
    const now = (this.deps.now?.() ?? new Date()).toISOString();
    const record: VaultEntryRecord = {
      id: this.deps.newId?.() ?? `vlt_${crypto.randomUUID().replaceAll("-", "")}`,
      site,
      username,
      displayName,
      category,
      agentPermission,
      profileIds,
      profileId: profileIds[0] ?? null,
      totpConfigured: Boolean(totpSecret),
      sealedPayload: await sealVaultPayload(
        key,
        JSON.stringify({ password, note, totpSecret } satisfies VaultSecretPayload),
      ),
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.store.add(record);
    await this.audit(caller, "vault_create", record, { category });
    return this.resource(record);
  }

  async list(query: {
    q?: string;
    profileId?: string;
    category?: string;
  }): Promise<{ vaultEntries: VaultEntryResource[]; entries: VaultEntryResource[] }> {
    this.masterKey();
    const category = query.category ? validCategory(query.category) : null;
    const needle = query.q?.trim().toLowerCase();
    let rows = await this.deps.store.list();
    if (category) rows = rows.filter((row) => row.category === category);
    if (query.profileId) {
      rows = rows.filter(
        (row) => row.profileId === query.profileId || row.profileIds.includes(query.profileId!),
      );
    }
    if (needle) {
      rows = rows.filter(
        (row) =>
          row.site.toLowerCase().includes(needle) ||
          row.username.toLowerCase().includes(needle) ||
          (row.displayName?.toLowerCase().includes(needle) ?? false),
      );
    }
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const entries = rows.slice(0, LIST_MAX).map((row) => this.resource(row));
    // Both keys: `vaultEntries` is the AIP collection name;
    // `entries` is what the shared console reads.
    return { vaultEntries: entries, entries };
  }

  /** Single read surfaces the note — the password stays reveal-only. */
  async get(id: string): Promise<VaultEntryResource> {
    const key = this.masterKey();
    const record = await this.requireEntry(id);
    const payload = await this.unseal(key, record);
    return this.resource(record, payload.note);
  }

  async update(
    caller: VaultCaller,
    id: string,
    body: Record<string, unknown>,
  ): Promise<VaultEntryResource> {
    this.requireOperate(caller);
    const key = this.masterKey();
    const record = await this.requireEntry(id);
    const next: VaultEntryRecord = { ...record };
    if (body["site"] !== undefined) next.site = validSite(body["site"]);
    if (body["username"] !== undefined) next.username = validUsername(body["username"]);
    if (body["displayName"] !== undefined) {
      next.displayName = validDisplayName(body["displayName"]);
    }
    if (body["category"] !== undefined) next.category = validCategory(body["category"]);
    if (body["agentPermission"] !== undefined) {
      next.agentPermission = validAgentPermission(body["agentPermission"]);
    }
    if (body["profileIds"] !== undefined) {
      const ids = await this.validProfileIds(body["profileIds"]);
      next.profileIds = ids;
      next.profileId = ids[0] ?? null;
    } else if (body["profileId"] !== undefined) {
      const ids = await this.validProfileIds(
        body["profileId"] === null ? [] : [body["profileId"]],
      );
      next.profileIds = ids;
      next.profileId = ids[0] ?? null;
    }
    if (
      body["password"] !== undefined ||
      body["note"] !== undefined ||
      body["totpSecret"] !== undefined
    ) {
      // Re-seal with a fresh data key, preserving whichever part
      // of the payload the caller did not send.
      const current = await this.unseal(key, record);
      const payload: VaultSecretPayload = {
        password:
          body["password"] !== undefined
            ? validPassword(body["password"])
            : current.password,
        note: body["note"] !== undefined ? validNote(body["note"]) : current.note,
        totpSecret:
          body["totpSecret"] !== undefined
            ? validTotpSecret(body["totpSecret"])
            : current.totpSecret,
      };
      next.sealedPayload = await sealVaultPayload(key, JSON.stringify(payload));
      next.totpConfigured = Boolean(payload.totpSecret);
    }
    next.updatedAt = (this.deps.now?.() ?? new Date()).toISOString();
    await this.deps.store.update(next);
    await this.audit(caller, "vault_update", next);
    return this.resource(next);
  }

  async remove(caller: VaultCaller, id: string): Promise<void> {
    this.requireOperate(caller);
    this.masterKey();
    const record = await this.requireEntry(id);
    // Hard delete: the row and its ciphertext are destroyed.
    await this.deps.store.remove(id);
    await this.audit(caller, "vault_delete", record);
  }

  /**
   * The ask gate, shared by reveal and totp: agent-channel
   * callers are refused "ask" entries, and the refusal is
   * audited like a successful reveal.
   */
  private async assertAgentAllowed(
    caller: VaultCaller,
    record: VaultEntryRecord,
    verb: "reveal" | "totp",
  ): Promise<void> {
    if (!caller.viaApiKey || record.agentPermission !== "ask") return;
    await this.audit(
      caller,
      verb === "totp" ? "vault_totp_denied" : "vault_reveal_denied",
      record,
      { reason: "VAULT_APPROVAL_REQUIRED" },
    );
    throw new ApiError(
      "PERMISSION_DENIED",
      "This credential is set to ask first: reveal it in the console, or change its agent permission to auto.",
      "VAULT_APPROVAL_REQUIRED",
    );
  }

  async reveal(
    caller: VaultCaller,
    id: string,
  ): Promise<VaultEntryResource & { password: string }> {
    this.requireOperate(caller);
    const key = this.masterKey();
    const record = await this.requireEntry(id);
    await this.assertAgentAllowed(caller, record, "reveal");
    const payload = await this.unseal(key, record);
    await this.audit(caller, "vault_reveal", record);
    return { ...this.resource(record), password: payload.password };
  }

  async totp(
    caller: VaultCaller,
    id: string,
  ): Promise<VaultEntryResource & { code: string; remainingSeconds: number; period: number }> {
    this.requireOperate(caller);
    const key = this.masterKey();
    const record = await this.requireEntry(id);
    await this.assertAgentAllowed(caller, record, "totp");
    const payload = await this.unseal(key, record);
    if (!payload.totpSecret) {
      throw new ApiError(
        "FAILED_PRECONDITION",
        "This secure store entry has no TOTP secret configured.",
        "TOTP_NOT_CONFIGURED",
      );
    }
    const totp = await totpAt(payload.totpSecret);
    await this.audit(caller, "vault_totp", record);
    return { ...this.resource(record), ...totp };
  }
}
