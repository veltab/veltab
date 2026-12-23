/**
 * API-key browser scope: an identity may carry a profile id
 * allow-list (managed API keys created with selected browsers).
 * Empty or absent means unrestricted — session callers and the
 * bootstrap key never carry a scope. Enforcement mirrors the
 * cloud principal's profileAllowed/assertProfileAllowed so both
 * editions answer scoped-out access identically.
 */

import { ApiError } from "./errors";
import type { GatewayIdentity } from "./index";

/** True when the identity may read or operate this profile. */
export function profileAllowed(identity: GatewayIdentity, profileId: string): boolean {
  return (
    !identity.profileIds ||
    identity.profileIds.length === 0 ||
    identity.profileIds.includes(profileId)
  );
}

/** Throw PERMISSION_DENIED when the identity is scoped away from this profile. */
export function assertProfileAllowed(identity: GatewayIdentity, profileId: string): void {
  if (!profileAllowed(identity, profileId)) {
    throw new ApiError(
      "PERMISSION_DENIED",
      "This API key is not scoped to that browser.",
      "KEY_PROFILE_SCOPE_DENIED",
    );
  }
}
