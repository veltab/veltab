export interface Profile {
  id: string;
  name: string;
  seed: number;
  timezone: string;
  lang: string;
  proxy?: string;
  tags?: string[];
  startUrl?: string;
  extensions?: string[];
  createdAt: string;
  exists: boolean;
  running: boolean;
  cdpReady: boolean;
  browserVersion?: string;
  controller: "idle" | "automation" | "human";
  leaseHolder?: string;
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
      if (data.error) message = data.error;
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
    request<{ url: string; mode: string; controller: string }>(
      `/api/profiles/${id}/takeover-url?mode=${mode}`,
    ),
  logs: (id: string) => request<{ logs: string }>(`/api/profiles/${id}/logs`),
  batch: (action: "start" | "stop") =>
    request("/api/profiles/batch", {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
  geo: (proxy?: string) =>
    request<{ geo: Record<string, unknown> }>(
      `/api/geo?force=1${proxy ? `&proxy=${encodeURIComponent(proxy)}` : ""}`,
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
  lease: (id: string, action: string, force = false) =>
    request(`/api/profiles/${id}/lease`, {
      method: "POST",
      body: JSON.stringify({ action, force }),
    }),
  extensions: (id: string) =>
    request<{ extensions: string[] }>(`/api/profiles/${id}/extensions`),
  installExtension: async (id: string, name: string, file: File) => {
    const res = await fetch(
      `/api/profiles/${id}/extensions?name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/zip" },
        body: await file.arrayBuffer(),
      },
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ extensions: string[] }>;
  },
  removeExtension: (id: string, name: string) =>
    request<{ extensions: string[] }>(
      `/api/profiles/${id}/extensions/${encodeURIComponent(name)}`,
      { method: "DELETE" },
    ),
  backupPlain: async () => {
    const res = await fetch("/api/backup", { credentials: "same-origin" });
    if (!res.ok) throw new Error("backup failed");
    return res.blob();
  },
  backupEncrypted: async (password: string) => {
    const res = await fetch("/api/backup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) throw new Error("backup failed");
    return res.blob();
  },
  disk: (id: string) =>
    request<{ totalMb: number; cacheMb: number }>(`/api/profiles/${id}/disk`),
  audit: () => request<{ entries: AuditEntry[] }>("/api/audit"),
  users: () =>
    request<{
      users: { username: string; role: string; profiles: string[] }[];
    }>("/api/users"),
  createUser: (body: Record<string, unknown>) =>
    request("/api/users", { method: "POST", body: JSON.stringify(body) }),
  updateUser: (body: Record<string, unknown>) =>
    request("/api/users", { method: "PATCH", body: JSON.stringify(body) }),
  deleteUser: (username: string) =>
    request("/api/users", {
      method: "DELETE",
      body: JSON.stringify({ username }),
    }),
  restore: async (file: File, password: string) => {
    const res = await fetch("/api/restore", {
      method: "POST",
      credentials: "same-origin",
      headers: password ? { "x-backup-password": password } : {},
      body: await file.arrayBuffer(),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
    }
    return res.json();
  },
};
