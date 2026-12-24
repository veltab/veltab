/**
 * Session API for the console host: login/logout/me over /v1. All
 * data calls ride the shared http-adapter (@veltab/console) — this
 * file is only the identity plumbing.
 */

export interface User {
  username: string;
  role: "admin" | "operator" | "viewer";
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const data = (await response.json()) as { error?: { message?: string } };
      if (data.error?.message) message = data.error.message;
    } catch {
      // Keep the default.
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T;
}

/** Notify webhook settings as /v1/me carries them (never the secret). */
export interface NotifySettings {
  notifyWebhookUrl: string | null;
  notifyWebhookConfigured: boolean;
  notifyWebhookEnabled: boolean;
  /** Subscribed events; null = every event. */
  notifyWebhookEvents: string[] | null;
  /** Stored secret exists but can no longer be decrypted. */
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

export const api = {
  me: () => request<{ user: User } & NotifySettings>("/v1/me"),
  login: (username: string, password: string) =>
    request<{ user: User }>("/v1/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request("/v1/logout", { method: "POST", body: "{}" }),
  updateNotify: (patch: NotifySettingsPatch) =>
    request<NotifySettings>("/v1/me", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  notifyTest: () =>
    request<{ ok: boolean; delivery: NotifyDelivery }>("/v1/me:notifyTest", {
      method: "POST",
      body: "{}",
    }),
  /** Rotate the signing secret; the plaintext comes back exactly once. */
  notifySecret: () =>
    request<{ secret: string } & NotifySettings>("/v1/me:notifySecret", {
      method: "POST",
      body: "{}",
    }),
  notifyDeliveries: () =>
    request<{ deliveries: NotifyDelivery[] }>("/v1/notifyDeliveries"),
};
