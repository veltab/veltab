/**
 * Playwright (Juggler) relay policy for the local server
 * (ADR-0039): who may open a relay to a profile, and the
 * one-external-client-per-profile registry. The transport (the
 * raw Node upgrade pipe to the bridge's `bridgeWs` channel)
 * stays in main.ts; this module is the decision + bookkeeping,
 * mirroring the cloud gateway's pre-checks in local terms.
 */

export interface PlaywrightRefusal {
  status: number;
  statusText: string;
  reason: string;
  message: string;
}

function refusal(
  status: number,
  statusText: string,
  reason: string,
  message: string,
): PlaywrightRefusal {
  return { status, statusText, reason, message };
}

/**
 * Decide whether a Playwright connect may proceed. Returns the
 * refusal to send back, or null to allow the connect. Identity is
 * the local session/API-key identity (signed tokens never reach
 * this check — the relay does not accept them).
 */
export function playwrightRefusal(input: {
  identity: { role: string } | null;
  record: { engine: string } | null;
  running: boolean;
  controller: string;
  alreadyConnected: boolean;
}): PlaywrightRefusal | null {
  if (!input.identity) {
    return refusal(401, "Unauthorized", "UNAUTHENTICATED", "unauthenticated");
  }
  if (input.identity.role === "viewer") {
    return refusal(403, "Forbidden", "PERMISSION_DENIED", "viewer role cannot operate");
  }
  if (!input.record) {
    return refusal(404, "Not Found", "PROFILE_NOT_FOUND", "profile not found");
  }
  if ((input.record.engine === "" ? "chromium" : input.record.engine) !== "firefox") {
    return refusal(
      409,
      "Conflict",
      "PLAYWRIGHT_ENGINE_UNSUPPORTED",
      "Playwright connect is only available for the firefox engine.",
    );
  }
  if (!input.running) {
    return refusal(409, "Conflict", "PROFILE_NOT_RUNNING", "Start the profile first.");
  }
  if (input.controller === "human") {
    return refusal(409, "Conflict", "LEASE_HELD", "human lease active");
  }
  if (input.alreadyConnected) {
    return refusal(
      409,
      "Conflict",
      "PLAYWRIGHT_CONNECTION_LIMIT",
      "A Playwright client is already connected to this browser.",
    );
  }
  return null;
}

/** Profiles with a live Playwright relay in this process. */
export class PlaywrightRelayRegistry {
  private readonly active = new Set<string>();

  has(profileId: string): boolean {
    return this.active.has(profileId);
  }

  /** Claim the profile's single external-client slot. */
  acquire(profileId: string): void {
    this.active.add(profileId);
  }

  /** Free the slot (socket closed, whatever the cause). */
  release(profileId: string): void {
    this.active.delete(profileId);
  }
}
