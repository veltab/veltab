/**
 * Open-source BrowserAdapter over /api/* (see lib/api.ts). Maps the
 * Go profile rows onto the shared normalized profile; capabilities
 * declare what this edition supports (roles + backup, no nodes /
 * migrate / platform-screen / idle-auto-snapshot / quota / server
 * search / pagination).
 */
import type {
  BrowserAdapter,
  BrowserProfile,
} from "@veltab/console/adapter";
import { api, type Profile } from "./api";

function proxyHost(masked?: string): string | null {
  if (!masked) return null;
  return masked
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^\*\*\*@/, "");
}

const cdpReadyById = new Map<string, boolean>();

function normalize(p: Profile): BrowserProfile {
  cdpReadyById.set(p.id, p.cdpReady);
  return {
    id: p.id,
    displayName: p.name,
    state: p.running ? "running" : "stopped",
    controller: p.controller,
    seed: p.seed,
    timezone: p.timezone,
    language: p.lang,
    proxyHost: proxyHost(p.proxy),
    hasProxy: Boolean(p.proxy),
    proxyUriMasked: p.proxy ?? null,
    tags: p.tags ?? [],
    startUrl: p.startUrl ?? null,
    platform: p.platform ?? null,
    chromeVersion: p.browserVersion ?? null,
    backend: "node",
    createdAt: p.createdAt,
    startedAt: p.startedAt ?? null,
    viewerCount: p.viewers,
    lease: p.leaseExpiresAt
      ? {
          holderType: p.controller === "human" ? "human" : "unknown",
          holder: p.leaseHolder ?? null,
          ...(typeof p.leaseHeldBySelf === "boolean"
            ? { heldBySelf: p.leaseHeldBySelf }
            : {}),
          expiresAt: new Date(p.leaseExpiresAt).toISOString(),
        }
      : null,
    connection: {
      cdpEndpoint: `${window.location.origin}/cdp/${p.id}`,
      mcpEndpoint: `${window.location.origin}/mcp`,
    },
    cdpReady: p.cdpReady,
  };
}

export const browserAdapter: BrowserAdapter = {
  // audit is always implemented here; the host gates the page on
  // the admin role (the /api/audit endpoint itself is admin-only).
  capabilities: { roles: true, backup: true, audit: true, platform: true },

  async listAudit() {
    const res = await api.audit();
    return {
      entries: (res.entries ?? []).map((entry) => {
        const { at, actor, action, ...rest } = entry;
        return {
          at,
          actor,
          action,
          detail: Object.keys(rest).length ? JSON.stringify(rest) : null,
        };
      }),
    };
  },

  async list() {
    const res = await api.profiles();
    const profiles = (res.profiles ?? []).map(normalize);
    return { profiles, totalSize: profiles.length };
  },
  async get(id) {
    const res = await api.profile(id);
    if (!res.profile) throw new Error("browser not found");
    return normalize(res.profile);
  },
  create: (input) =>
    api.createProfile({
      name: input.displayName,
      proxy: input.proxyUri ?? "",
      timezone: input.timezone,
      lang: input.language,
      tags: input.tags,
      startUrl: input.startUrl ?? "",
      start: input.startImmediately,
      ...(input.platform ? { platform: input.platform } : {}),
      // The dialog always resolves an engine for this edition
      // (ADR-0027): the agent stores what it is given, and an
      // omitted field would fall back to its legacy default.
      ...(input.engine ? { engine: input.engine } : {}),
    }),
  update: (id, input) => {
    const body: Record<string, unknown> = {};
    if (input.displayName !== undefined) body.name = input.displayName;
    if (input.timezone !== undefined) body.timezone = input.timezone;
    if (input.language !== undefined) body.lang = input.language;
    // Three-state proxy: omitted = unchanged, null = clear (""),
    // string = replace. Masked values never reach here.
    if (input.proxyUri !== undefined) body.proxy = input.proxyUri ?? "";
    if (input.tags !== undefined) body.tags = input.tags;
    if (input.platform !== undefined) body.platform = input.platform;
    if (input.startUrl !== undefined) body.startUrl = input.startUrl ?? "";
    return api.updateProfile(id, body);
  },
  start: (id) => api.action(id, "start"),
  stop: (id) => api.action(id, "stop"),
  remove: (id) => api.deleteProfile(id, true),
  batch: (action, ids) => api.batch(action, ids),
  clone: async (id, name) => {
    if (name) return api.clone(id, name);
    const profile = await browserAdapter.get(id);
    return api.clone(id, `${profile.displayName}-copy`);
  },
  screenshotUrl: (id, tick) =>
    cdpReadyById.get(id) ? `/api/profiles/${id}/screenshot?t=${tick}` : null,
  remoteUrl: async (id, mode) => {
    const res = await api.takeoverUrl(id, mode);
    return { url: res.url };
  },
  remoteSession: async (id, mode) => {
    const res = await api.takeoverUrl(id, mode);
    return {
      wsUrl: res.wsUrl,
      pageUrl: res.url,
      mode: res.mode === "control" ? "control" : "watch",
      qualityTier: res.qualityTier === "smooth" ? "smooth" : "clear",
      clearQualityEntitled: res.clearQualityEntitled ?? true,
    };
  },
  lease: (id, action, force, watcherId) =>
    api.lease(id, action, force, watcherId),
  proxyCheck: (id) => api.proxyCheck(id),
  calibrate: async (id) => {
    const res = await api.calibrate(id);
    return {
      changed: res.changed,
      geo: res.geo as
        | { ip?: string; country?: string; city?: string; timezone?: string; lang?: string }
        | undefined,
    };
  },
  selfcheck: (id) => api.selfcheck(id),
  listSnapshots: async (id) => {
    const res = await api.snapshots(id);
    return (res.snapshots ?? []).map((s) => ({
      id: s.name,
      label: s.name,
      sizeBytes: s.size,
      createdAt: s.createdAt,
    }));
  },
  createSnapshot: (id, label) => api.createSnapshot(id, label),
  restoreSnapshot: (id, snapshotId) => api.restoreSnapshot(id, snapshotId),
  deleteSnapshot: (id, snapshotId) => api.deleteSnapshot(id, snapshotId),
  listExtensions: async (id) => (await api.extensions(id)).extensions ?? [],
  installExtension: (id, file) => api.installExtension(id, file),
  removeExtension: (id, name) => api.removeExtension(id, name),
  logs: async (id) => (await api.logs(id)).logs ?? "",
  disk: (id) => api.disk(id),
  cleanCache: (id) => api.cleanCache(id),
  backup: {
    export: (password) =>
      password ? api.backupEncrypted(password) : api.backupPlain(),
    import: async (file, password, overwrite) => {
      const result = await api.restore(file, password, overwrite);
      return {
        restored: Array.isArray(result?.restored) ? result.restored.length : 0,
        skipped: Array.isArray(result?.skipped) ? result.skipped.length : 0,
      };
    },
  },
};
