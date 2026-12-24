/**
 * Failure wording for the selfcheck's `data` item. A SidecarError
 * means the sidecar answered — the failure is at the operation
 * level and its message (status + body) is the diagnosis. Anything
 * else means the channel itself never got a response, which is
 * the only case that may read as "unreachable": the catch-all
 * that labeled every diskUsage failure "sidecar unreachable" hid
 * a 401 auth rejection behind a connectivity claim.
 */

import { SidecarError } from "@veltab/host";

/** The `data` item's detail string for a failed diskUsage call. */
export function dataFailureDetail(error: unknown): string {
  if (error instanceof SidecarError) {
    return `disk usage failed: ${error.message}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `sidecar unreachable: ${message}`;
}
