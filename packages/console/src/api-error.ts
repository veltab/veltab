/**
 * Maps cloud API error reasons to localized console copy. Cloud
 * ApiError carries a machine-readable `reason` and `metadata`; other
 * error sources lack them and are skipped. Known reasons render the
 * matching locale string, invalid metadata falls back, and unknown or
 * plain errors keep the existing behavior: the Error message when
 * present, otherwise the caller's fallback.
 */
import type { Messages } from "./i18n/index";

type StringMessageKey = {
  [K in keyof Messages]: Messages[K] extends string ? K : never;
}[keyof Messages];

const REASON_KEYS: Record<string, StringMessageKey> = {
  ACTIVE_HOURS_EXCEEDED: "apiErrorActiveHours",
  PROFILE_NOT_RUNNING: "apiErrorProfileNotRunning",
  PROFILE_RUNNING: "apiErrorProfileRunning",
  PROFILE_NAME_EXISTS: "apiErrorProfileNameExists",
  NODE_OFFLINE: "apiErrorNodeOffline",
  NODE_DISABLED: "apiErrorNodeDisabled",
  NO_NODE_AVAILABLE: "apiErrorNoNodeAvailable",
  NODE_AT_CAPACITY: "apiErrorNodeAtCapacity",
  NODE_ENGINE_UNSUPPORTED: "apiErrorNodeEngineUnsupported",
  NODE_NOT_SELECTED: "apiErrorNodeNotSelected",
  LEASE_HELD: "apiErrorLeaseHeld",
  SNAPSHOT_FAILED: "apiErrorSnapshotFailed",
  SNAPSHOT_DATA_MISSING: "apiErrorSnapshotDataMissing",
  SNAPSHOTS_NOT_CONFIGURED: "apiErrorSnapshotsNotConfigured",
  EXTENSION_INSTALL_FAILED: "apiErrorExtensionInstallFailed",
  VAULT_NOT_CONFIGURED: "apiErrorVaultNotConfigured",
  VAULT_APPROVAL_REQUIRED: "apiErrorVaultApprovalRequired",
  GEO_DETECT_FAILED: "apiErrorGeoDetectFailed",
  MAINTENANCE_MODE: "apiErrorMaintenance",
  RATE_LIMITED: "apiErrorRateLimited",
  BACKEND_ERROR: "apiErrorBackend",
  BACKEND_UNSUPPORTED: "apiErrorBackendUnsupported",
  ALREADY_ON_BACKEND: "apiErrorAlreadyOnBackend",
  NO_PROFILE_DATA: "apiErrorNoProfileData",
  CAMERA_INGEST_UNAVAILABLE: "apiErrorCameraUnavailable",
  EMAIL_NOT_VERIFIED: "apiErrorEmailNotVerified",
  ACCOUNT_BANNED: "apiErrorAccountBanned",
  SCHEMA_MIGRATION_PENDING: "apiErrorServiceUpdating",
  BILLING_NOT_CONFIGURED: "apiErrorBillingNotConfigured",
};

function parseInteger(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((entry) => typeof entry === "string");
}

function defaultText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function errorReason(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as { reason?: unknown };
  return typeof candidate.reason === "string" && candidate.reason
    ? candidate.reason
    : null;
}

export function apiErrorText(
  error: unknown,
  t: Messages,
  fallback: string,
): string {
  const reason = errorReason(error);
  if (!reason) return defaultText(error, fallback);
  const candidate = error as { metadata?: unknown };
  const metadata = isStringRecord(candidate.metadata)
    ? candidate.metadata
    : {};

  if (reason === "RESIDENT_SLOTS_EXHAUSTED") {
    const total = parseInteger(metadata["totalSlots"]);
    if (total === null) return defaultText(error, fallback);
    return total <= 0 ? t.apiErrorResidentNone : t.apiErrorResidentFull(total);
  }
  if (reason === "CONCURRENT_LIMIT_EXCEEDED") {
    const limit = parseInteger(metadata["limit"]);
    if (limit === null || limit <= 0) return defaultText(error, fallback);
    return t.apiErrorConcurrentLimit(limit);
  }
  const key = REASON_KEYS[reason];
  if (key) return t[key];
  return defaultText(error, fallback);
}
