import type { BrowserAdapter } from "./adapter";

const heartbeats = new Map<string, number>();

export function stopRemoteHeartbeat(id: string): void {
  const existing = heartbeats.get(id);
  if (existing !== undefined) {
    window.clearInterval(existing);
    heartbeats.delete(id);
  }
}

export function trackRemoteHeartbeat(
  adapter: BrowserAdapter,
  id: string,
  popup: Window | null,
): void {
  stopRemoteHeartbeat(id);
  if (!popup) return;
  const timer = window.setInterval(() => {
    if (popup.closed) {
      stopRemoteHeartbeat(id);
      return;
    }
    adapter.lease(id, "heartbeat").catch(() => {
      stopRemoteHeartbeat(id);
    });
  }, 2 * 60 * 1000);
  heartbeats.set(id, timer);
}

/**
 * Open the signed watch/takeover URL in a new window. Control mode
 * heartbeats the lease until the popup closes.
 */
export async function openRemoteWindow(
  adapter: BrowserAdapter,
  id: string,
  mode: "watch" | "control",
): Promise<void> {
  const { url } = await adapter.remoteUrl(id, mode);
  const popup = window.open(url, "_blank");
  if (!popup) return;
  if (mode !== "control") return;
  trackRemoteHeartbeat(adapter, id, popup);
}
