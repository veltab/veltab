/**
 * Session policies as pure functions: given a running session and
 * its observations, decide the next action. The same policy runs
 * under every scheduler — Node timers (self-hosted) and Durable
 * Object alarms (cloud) — so behavior cannot drift between
 * editions. Ported from the Go watchdog's idle/health decisions.
 */

export type SessionAction =
  | { kind: "idle-stop" }
  | { kind: "health-restart" }
  | { kind: "rolling-snapshot" }
  | { kind: "none" };

export interface SessionObservation {
  /** Probe of the browser control channel succeeded. */
  healthy: boolean;
  /** Last known automation/human input, epoch ms; null = never. */
  lastActivityAt: number | null;
  /** Epoch ms of the last rolling snapshot, null = none taken. */
  lastSnapshotAt: number | null;
}

export interface SessionPolicyInput {
  /** Epoch ms now. */
  now: number;
  /** Effective idle auto-stop minutes; 0 = disabled. */
  idleStopMinutes: number | null;
  /** Rolling snapshot interval minutes; 0/undefined = disabled. */
  rollingSnapshotMinutes?: number;
}

/**
 * Decide the next session action. Order matters: a wedged browser
 * restarts even when idle-stop would also fire (the restart path
 * snapshots /data first on ephemeral runtimes).
 */
export function evaluateSessionPolicy(
  observation: SessionObservation,
  input: SessionPolicyInput,
): SessionAction {
  if (!observation.healthy) return { kind: "health-restart" };
  const idleMs =
    input.idleStopMinutes && input.idleStopMinutes > 0
      ? input.idleStopMinutes * 60_000
      : null;
  if (
    idleMs !== null &&
    observation.lastActivityAt !== null &&
    input.now - observation.lastActivityAt >= idleMs
  ) {
    return { kind: "idle-stop" };
  }
  const snapshotMs = (input.rollingSnapshotMinutes ?? 0) * 60_000;
  if (
    snapshotMs > 0 &&
    (observation.lastSnapshotAt === null ||
      input.now - observation.lastSnapshotAt >= snapshotMs)
  ) {
    return { kind: "rolling-snapshot" };
  }
  return { kind: "none" };
}
