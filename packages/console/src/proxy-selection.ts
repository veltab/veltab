/**
 * Proxy picker value + pure selection logic (@veltab/console).
 * Kept free of React/UI imports so the create dialog's submit
 * mapping and the check-warning gate are unit-testable without
 * rendering (same split as engine-selection / placement-selection).
 */
import type { ProxyCheckResult, ProxyInfo, ProxyInput } from "./adapter";
import {
  defaultProxyPort,
  parseProxyUriParts,
  type ProxyUriParts,
} from "./proxy-uri";

/**
 * The one proxy choice shared by the create dialog and the list's
 * proxy editor: a library entry, a pasted link (optionally saved
 * to the library on submit), or no proxy at all.
 */
export type ProxyPickerValue =
  | { kind: "library"; proxyId: string | null }
  | { kind: "manual"; uri: string; saveToLibrary: boolean }
  | { kind: "direct" };

/** Check lifecycle for a pasted URI, as reported by ProxyPicker. */
export interface ProxyUriCheckState {
  /** The exact URI string the state belongs to. */
  uri: string;
  status: "idle" | "checking" | "ok" | "failed";
  result?: ProxyCheckResult;
}

export const IDLE_PROXY_CHECK: ProxyUriCheckState = { uri: "", status: "idle" };

/**
 * Default mode when a form opens: the library when the edition
 * serves one and it holds entries (the common repeat case),
 * otherwise paste-a-link.
 */
export function defaultProxyPickerValue(input: {
  libraryAvailable: boolean;
  libraryCount: number;
  preselectedProxyId?: string | null;
  /** First library row, selected by default in library mode. */
  firstProxyId?: string | null;
}): ProxyPickerValue {
  if (input.preselectedProxyId) {
    return { kind: "library", proxyId: input.preselectedProxyId };
  }
  if (input.libraryAvailable && input.libraryCount > 0) {
    // Select the first row outright: library mode with nothing
    // selected would silently create a direct browser.
    return { kind: "library", proxyId: input.firstProxyId ?? null };
  }
  return { kind: "manual", uri: "", saveToLibrary: false };
}

/** Exit place label for a library row: country · city, else region. */
export function proxyExitPlace(proxy: ProxyInfo): string | null {
  const place = [proxy.exitCountry, proxy.exitCity].filter(Boolean).join(" · ");
  return place || proxy.region || null;
}

/** True when a library entry carries any detected exit at all. */
function hasRecordedExit(proxy: ProxyInfo): boolean {
  return Boolean(
    proxy.exitIp ||
      proxy.exitCountry ||
      proxy.exitRegion ||
      proxy.exitCity ||
      proxy.exitTimezone ||
      proxy.exitLanguage,
  );
}

/**
 * The exit already on record for a profile, before any manual
 * check: the bound library entry's detected exit (place plus the
 * ip/timezone parts), else the profile's own region as a bare
 * place. Null when nothing is known — the row keeps its em dash.
 * This is recorded data, not a live check: callers must not
 * present it as "connected".
 */
export function recordedExit(
  detail: { proxyId?: string | null; region?: string | null },
  libraryProxies: ProxyInfo[],
): { place: string; parts: string[] } | null {
  const bound = detail.proxyId
    ? libraryProxies.find((row) => row.id === detail.proxyId)
    : undefined;
  if (bound && hasRecordedExit(bound)) {
    const place =
      [bound.exitCountry, bound.exitCity].filter(Boolean).join(" · ") ||
      bound.region ||
      detail.region;
    if (place) {
      const parts = [bound.exitIp, bound.exitTimezone].filter(Boolean) as string[];
      return { place, parts };
    }
  }
  return detail.region ? { place: detail.region, parts: [] } : null;
}

/**
 * The timezone/language a new profile will calibrate to for this
 * value, when already known: a library entry's recorded exit, or
 * a successful manual check. Null when the exit is still unknown
 * (direct, unchecked, or check failed) — the consequence line
 * only renders facts, never guesses.
 */
export function knownExitCalibration(
  value: ProxyPickerValue,
  libraryProxies: ProxyInfo[],
  check: ProxyUriCheckState,
): { timezone?: string; language?: string } | null {
  if (value.kind === "library") {
    const proxy = libraryProxies.find((row) => row.id === value.proxyId);
    if (!proxy) return null;
    if (!proxy.exitTimezone && !proxy.exitLanguage) return null;
    return {
      timezone: proxy.exitTimezone ?? undefined,
      language: proxy.exitLanguage ?? undefined,
    };
  }
  if (value.kind === "manual") {
    if (check.status !== "ok" || check.uri !== value.uri.trim()) return null;
    const geo = check.result?.geo;
    if (!geo?.timezone && !geo?.lang) return null;
    return { timezone: geo?.timezone, language: geo?.lang };
  }
  return null;
}

/**
 * Soft intercept for a failed pre-check: submitting with a pasted
 * URI whose check failed (for the exact current URI text) first
 * surfaces the warning and renames the submit button; only a
 * second submit — after the warning was acknowledged for that
 * same URI — goes through. Editing the URI resets the gate
 * because the acknowledged/warned URI no longer matches.
 */
export function proxyCheckGate(input: {
  value: ProxyPickerValue;
  check: ProxyUriCheckState;
  warnedUri: string | null;
}): { blocked: boolean; failedUri: string | null } {
  if (input.value.kind !== "manual") return { blocked: false, failedUri: null };
  const uri = input.value.uri.trim();
  if (!uri) return { blocked: false, failedUri: null };
  const failed =
    input.check.status === "failed" && input.check.uri === uri;
  if (!failed) return { blocked: false, failedUri: null };
  return { blocked: input.warnedUri !== uri, failedUri: uri };
}

/**
 * Build the library-create body for the paste-and-save path from
 * parsed URI parts. The display name is generated by the caller
 * (it owns the profile name); credentials ride along only when
 * the URI carries them.
 */
export function proxyInputFromParts(
  parts: ProxyUriParts,
  displayName: string,
): ProxyInput {
  const input: ProxyInput = {
    displayName,
    protocol: parts.protocol,
    host: parts.host,
    port: parts.port ?? defaultProxyPort(parts.protocol),
  };
  // Credentials copy over only when the URI carries them; the
  // loop keeps the two optional fields on one code path.
  for (const key of ["username", "password"] as const) {
    const value = parts[key];
    if (value) input[key] = value;
  }
  return input;
}

/** Parse a pasted URI into library-create input, or null if invalid. */
export function proxyInputFromUri(
  uri: string,
  displayName: string,
): ProxyInput | null {
  const parts = parseProxyUriParts(uri);
  return parts ? proxyInputFromParts(parts, displayName) : null;
}

/**
 * Resolve a picker value to the proxy fields of a create call.
 * Paste + save-to-library creates the entry first and binds by
 * id; a createProxy failure propagates so the caller aborts the
 * create instead of silently degrading to an unbound raw URI.
 * Callers validate the URI first — an unparseable save-to-library
 * URI throws.
 */
export async function resolveCreateProxy(
  value: ProxyPickerValue,
  createProxy:
    | ((input: ProxyInput) => Promise<ProxyInfo>)
    | undefined,
  displayName: string,
): Promise<{ proxyId?: string; proxyUri?: string }> {
  if (value.kind === "library") {
    return value.proxyId ? { proxyId: value.proxyId } : {};
  }
  if (value.kind === "manual") {
    const uri = value.uri.trim();
    if (!uri) return {};
    if (value.saveToLibrary && createProxy) {
      const input = proxyInputFromUri(uri, displayName);
      if (!input) throw new Error("invalid proxy uri");
      const created = await createProxy(input);
      return { proxyId: created.id };
    }
    return { proxyUri: uri };
  }
  return {};
}
