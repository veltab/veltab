export interface Profile {
  id: string;
  name: string;
  seed: number;
  timezone: string;
  lang: string;
  platform?: string | null;
  proxy?: string;
  tags?: string[];
  startUrl?: string;
  extensions?: string[];
  createdAt: string;
  startedAt?: string;
  exists: boolean;
  running: boolean;
  cdpReady: boolean;
  browserVersion?: string;
  controller: "idle" | "automation" | "human";
  leaseHolder?: string;
  leaseHeldBySelf?: boolean;
  leaseExpiresAt?: number;
  viewers: number;
  cdpConnections: number;
}

export interface User {
  username: string;
  role: "admin" | "operator" | "viewer";
  profiles: string[];
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      // AIP-193 shape {error:{message}}; legacy {error:"..."} tolerated.
      if (typeof data.error === "string") message = data.error;
      else if (data.error?.message) message = data.error.message;
    } catch {
      /* keep default */
    }
    throw new ApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<{ user: User }>("/api/me"),
  login: (username: string, password: string) =>
    request<{ ok: boolean }>("/api/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request("/api/logout", { method: "POST", body: "{}" }),
  profiles: () => request<{ profiles: Profile[] }>("/api/profiles"),
  profile: (id: string) => request<{ profile: Profile }>(`/api/profiles/${id}`),
  createProfile: (body: Record<string, unknown>) =>
    request<{ profile: Profile }>("/api/profiles", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateProfile: (id: string, body: Record<string, unknown>) =>
    request<{ profile: Profile }>(`/api/profiles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  action: (id: string, action: string, body?: unknown) =>
    request<{ profile: Profile }>(`/api/profiles/${id}/${action}`, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  deleteProfile: (id: string, deleteData = true) =>
    request(`/api/profiles/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ deleteData }),
    }),
  takeoverUrl: (id: string, mode: "watch" | "control") =>
    request<{
      url: string;
      wsUrl: string;
      mode: string;
      controller: string;
      qualityTier?: string;
      clearQualityEntitled?: boolean;
    }>(`/api/profiles/${id}/takeover-url?mode=${mode}`),
  logs: (id: string) => request<{ logs: string }>(`/api/profiles/${id}/logs`),
  batch: (action: "start" | "stop" | "delete", ids?: string[]) =>
    request<{
      results: { id: string; name: string; ok: boolean; error?: string }[];
    }>(
      "/api/profiles/batch",
      {
        method: "POST",
        body: JSON.stringify(ids?.length ? { action, ids } : { action }),
      },
    ),
  proxyCheck: (id: string) =>
    request<{
      ok: boolean;
      latencyMs?: number;
      error?: string;
      geo?: {
        ip?: string;
        country?: string;
        city?: string;
        timezone?: string;
        lang?: string;
      };
    }>(`/api/profiles/${id}/proxy-check`, { method: "POST", body: "{}" }),
  snapshots: (id: string) =>
    request<{ snapshots: { name: string; size: number; createdAt: string }[] }>(
      `/api/profiles/${id}/snapshots`,
    ),
  createSnapshot: (id: string, label: string) =>
    request(`/api/profiles/${id}/snapshots`, {
      method: "POST",
      body: JSON.stringify({ label }),
    }),
  deleteSnapshot: (id: string, name: string) =>
    request(`/api/profiles/${id}/snapshots/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  restoreSnapshot: (id: string, name: string) =>
    request(
      `/api/profiles/${id}/snapshots/${encodeURIComponent(name)}/restore`,
      { method: "POST", body: "{}" },
    ),
  selfcheck: (id: string) =>
    request<{
      checks: { name: string; status: string; detail: string }[];
    }>(`/api/profiles/${id}/selfcheck`, { method: "POST", body: "{}" }),
  clone: (id: string, name: string) =>
    request(`/api/profiles/${id}/clone`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  calibrate: (id: string) =>
    request<{ changed: boolean; geo?: Record<string, unknown> }>(
      `/api/profiles/${id}/calibrate`,
      { method: "POST", body: "{}" },
    ),
  cleanCache: (id: string) =>
    request(`/api/profiles/${id}/clean-cache`, { method: "POST", body: "{}" }),
  lease: (id: string, action: string, force = false, watcherId?: string) =>
    request(`/api/profiles/${id}/lease`, {
      method: "POST",
      body: JSON.stringify({
        action,
        force,
        ...(watcherId ? { watcherId } : {}),
      }),
    }),
  extensions: (id: string) =>
    request<{ extensions: string[] }>(`/api/profiles/${id}/extensions`),
  // The server derives the extension name from its manifest.
  installExtension: async (id: string, file: File) => {
    const res = await fetch(`/api/profiles/${id}/extensions`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/zip" },
      body: file,
    });
    if (!res.ok) {
      throw new ApiError(res.status, await parseApiError(res));
    }
    return res.json() as Promise<{ name: string; extensions: string[] }>;
  },
  removeExtension: (id: string, name: string) =>
    request<{ extensions: string[] }>(
      `/api/profiles/${id}/extensions/${encodeURIComponent(name)}`,
      { method: "DELETE" },
    ),
  backupPlain: async () => {
    const res = await fetch("/api/backup", { credentials: "same-origin" });
    if (!res.ok) {
      throw new ApiError(res.status, await parseApiError(res));
    }
    return res.blob();
  },
  backupEncrypted: async (password: string) => {
    const res = await fetch("/api/backup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      throw new ApiError(res.status, await parseApiError(res));
    }
    return res.blob();
  },
  disk: (id: string) =>
    request<{ totalMb: number; cacheMb: number }>(`/api/profiles/${id}/disk`),
  audit: () => request<{ entries: AuditEntry[] }>("/api/audit"),
  restore: async (file: File, password: string, overwrite = false) => {
    const res = await fetch(`/api/restore${overwrite ? "?overwrite=true" : ""}`, {
      method: "POST",
      credentials: "same-origin",
      headers: password ? { "x-backup-password": password } : {},
      body: file,
    });
    if (!res.ok) {
      throw new ApiError(res.status, await parseApiError(res));
    }
    return res.json();
  },
};

async function parseApiError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as {
    error?: string | { message?: string };
  };
  if (typeof data.error === "string") return data.error;
  if (data.error && typeof data.error.message === "string") {
    return data.error.message;
  }
  return `HTTP ${res.status}`;
}
