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

export const api = {
  me: () => request<{ user: User }>("/v1/me"),
  login: (username: string, password: string) =>
    request<{ user: User }>("/v1/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request("/v1/logout", { method: "POST", body: "{}" }),
};
