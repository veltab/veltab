/**
 * Fingerprint self-check assertions: pure check logic the
 * editions' selfcheck channels feed with values probed from the
 * running browser, so every edition asserts identically.
 *
 * Three groups:
 *   - TLS: the browser's ClientHello extension set diffed against
 *     the same-version vanilla Chromium baseline, with missing
 *     extensions named (route (a) item A3 — detection only; the
 *     gap is in the binary's TLS stack and no launch flag or
 *     persona value can close it).
 *   - Version triad: UA-CH full version == binary version,
 *     exactly (A1's hard assertion); the UA string is either the
 *     same full version or stock Chrome's reduced <major>.0.0.0
 *     form of it.
 *   - Fonts and WebGL: per-persona minimum measurable core-font
 *     count (A4) and the GPU string/caps pair check (A5).
 *   - Screen coherence: the reported screen equals the pinned
 *     launch screen and the viewport fits inside it (ADR-0056).
 */

import type { GpuCaps } from "@veltab/contract";
import type { GpuPersona } from "./gpu-persona";

export interface SelfcheckResult {
  status: "pass" | "fail" | "warn";
  detail: string;
}

// ----------------------------------------------------------------
// TLS extension baseline diff (A3)

const TLS_EXTENSION_NAMES: Record<number, string> = {
  0x0000: "server_name",
  0x0001: "max_fragment_length",
  0x0005: "status_request",
  0x000a: "supported_groups",
  0x000b: "ec_point_formats",
  0x000d: "signature_algorithms",
  0x000f: "heartbeat",
  0x0010: "application_layer_protocol_negotiation",
  0x0012: "signed_certificate_timestamp",
  0x0015: "padding",
  0x0017: "extended_master_secret",
  0x001b: "compress_certificate",
  0x0022: "delegated_credentials",
  0x0023: "session_ticket",
  0x002b: "supported_versions",
  0x002d: "psk_key_exchange_modes",
  0x0033: "key_share",
  0x00b6: "trust_anchors",
  0x44cd: "application_settings",
  0x4469: "application_settings",
  0xfe0d: "encrypted_client_hello",
  0xff01: "renegotiation_info",
};

/** Human name for a TLS extension codepoint (hex when unnamed). */
export function tlsExtensionName(code: number): string {
  return (
    TLS_EXTENSION_NAMES[code] ??
    `0x${code.toString(16).padStart(4, "0")}`
  );
}

/**
 * Vanilla Chromium ClientHello extension sets by major version,
 * in JA4 terms: GREASE values removed, server_name (0x0000) and
 * ALPN (0x0010) excluded (the JA4 hashed list omits both), sorted
 * ascending. The 151 baseline combines public JA4 records for
 * t13d1516h2 with the trust_anchors extension (0x00b6) that vanilla
 * Chromium 151 ships and the pinned fingerprint build omits
 * (measured 2026-12-24); the diff below is expected to keep
 * flagging trust_anchors until a build carries it — that standing
 * failure is the route (b) acceptance evidence, not a defect of
 * this check.
 */
export const VANILLA_CHROMIUM_TLS_EXTENSIONS: Record<
  string,
  readonly number[]
> = {
  "151": [
    0x0005, 0x000a, 0x000b, 0x000d, 0x0012, 0x0017, 0x001b, 0x0023,
    0x002b, 0x002d, 0x0033, 0x00b6, 0x44cd, 0xfe0d, 0xff01,
  ],
};

function isGrease(code: number): boolean {
  return (code & 0x0f0f) === 0x0a0a && (code >> 8) === (code & 0xff);
}

/**
 * Reduce a raw ClientHello extension list to the JA4 extension
 * set: GREASE, server_name and ALPN removed, deduplicated, sorted.
 */
export function ja4ExtensionSet(codes: Iterable<number>): number[] {
  const set = new Set<number>();
  for (const code of codes) {
    if (isGrease(code) || code === 0x0000 || code === 0x0010) continue;
    set.add(code);
  }
  return [...set].sort((a, b) => a - b);
}

export interface TlsExtensionDiff {
  /** Baseline the observed set was diffed against (null: none). */
  baseline: readonly number[] | null;
  missing: { code: number; name: string }[];
  extra: { code: number; name: string }[];
}

/** Diff an observed ClientHello extension list against a baseline. */
export function diffTlsExtensions(
  observed: Iterable<number>,
  majorVersion: string,
): TlsExtensionDiff {
  const baseline =
    VANILLA_CHROMIUM_TLS_EXTENSIONS[majorVersion] ?? null;
  if (!baseline) return { baseline: null, missing: [], extra: [] };
  const seen = new Set(ja4ExtensionSet(observed));
  const wanted = new Set(baseline);
  const missing = baseline
    .filter((code) => !seen.has(code))
    .map((code) => ({ code, name: tlsExtensionName(code) }));
  const extra = [...seen]
    .filter((code) => !wanted.has(code))
    .sort((a, b) => a - b)
    .map((code) => ({ code, name: tlsExtensionName(code) }));
  return { baseline, missing, extra };
}

/**
 * The tls-extensions selfcheck item. Fails while any baseline
 * extension is missing (on the pinned fingerprint build this
 * names trust_anchors — the known binary-layer gap); extensions
 * beyond the baseline are reported but never fail the check.
 */
export function checkTlsExtensions(
  observed: Iterable<number>,
  majorVersion: string,
): SelfcheckResult {
  const diff = diffTlsExtensions(observed, majorVersion);
  if (!diff.baseline) {
    return {
      status: "warn",
      detail: `no vanilla Chromium ${majorVersion} baseline recorded`,
    };
  }
  const extraNote = diff.extra.length
    ? `; extra: ${diff.extra.map((e) => e.name).join(", ")}`
    : "";
  if (diff.missing.length === 0) {
    return {
      status: "pass",
      detail:
        `extension set matches vanilla Chromium ${majorVersion}` +
        extraNote,
    };
  }
  return {
    status: "fail",
    detail:
      `missing vs vanilla Chromium ${majorVersion}: ` +
      diff.missing
        .map(
          (e) =>
            `${e.name} (0x${e.code.toString(16).padStart(4, "0")})`,
        )
        .join(", ") +
      extraNote,
  };
}

// ----------------------------------------------------------------
// Version triad (A1)

/** The version token of a UA string ("Chrome/151.0.7922.108"). */
export function versionFromUa(userAgent: string): string {
  const match = /(?:Chrome|Chromium)\/(\d+(?:\.\d+){3})/.exec(userAgent);
  return match?.[1] ?? "";
}

/** Major version component of a dotted version ("151.0..." -> "151"). */
export function majorVersion(version: string): string {
  return version.split(".")[0] ?? "";
}

export interface VersionTriad {
  /** The binary's own version (CDP /json/version Browser field). */
  binary: string;
  /** UA-CH fullVersionList version for the primary brand. */
  uaChFullVersion: string;
  /** Version token of the UA string. */
  uaVersion: string;
}

/**
 * The version readings of a profile, asserted at the strength
 * each reading actually carries. The fingerprint engine
 * historically drew the UA-CH full version from a seed table that
 * never matched the binary; the entrypoint now derives the
 * brand-version flag from the binary itself, and the UA-CH full
 * version must still equal the binary version exactly — that is
 * the drift this check exists to catch.
 *
 * The UA string is asserted more loosely: stock Chrome reduces
 * it to <major>.0.0.0, so a UA reading passes when it is either
 * the binary's full version or the reduced form of the same
 * major. A full-length UA version that differs from the binary
 * (the seed-table failure shape) still fails.
 */
export function checkVersionTriad(triad: VersionTriad): SelfcheckResult {
  const { binary, uaChFullVersion, uaVersion } = triad;
  if (!binary || !uaChFullVersion || !uaVersion) {
    return {
      status: "warn",
      detail:
        `version readings incomplete (binary "${binary}", ` +
        `UA-CH "${uaChFullVersion}", UA "${uaVersion}")`,
    };
  }
  const problems: string[] = [];
  if (uaChFullVersion !== binary) {
    problems.push(
      `UA-CH full version ${uaChFullVersion} != binary ${binary}`,
    );
  }
  const reducedUa = `${majorVersion(binary)}.0.0.0`;
  if (uaVersion !== binary && uaVersion !== reducedUa) {
    problems.push(
      `UA version ${uaVersion} != binary ${binary} ` +
        `or its reduced form ${reducedUa}`,
    );
  }
  if (problems.length > 0) {
    return {
      status: "fail",
      detail: `version mismatch: ${problems.join("; ")}`,
    };
  }
  return {
    status: "pass",
    detail:
      uaVersion === binary
        ? `all version readings ${binary}`
        : `UA-CH full version ${binary}; UA string reduced ` +
          `to ${uaVersion}`,
  };
}

// ----------------------------------------------------------------
// Core fonts (A4)

/**
 * Core font families per persona platform: the families a real
 * machine of that platform ships, probed by canvas measurement.
 * The browser image installs the real Windows font files
 * (ADR-0048: the platform is fixed to Windows; the macOS/Linux
 * tables remain for profiles created before that decision). The
 * floor is the minimum count that must measure as present for
 * the persona to read as a real machine of its kind.
 */
export const CORE_FONT_PROBES: Record<string, readonly string[]> = {
  windows: [
    "Arial", "Arial Black", "Book Antiqua", "Calibri", "Cambria",
    "Century Gothic", "Comic Sans MS", "Consolas", "Courier New",
    "Garamond", "Georgia", "Impact", "Lucida Console",
    "Palatino Linotype", "Segoe UI", "Tahoma", "Times New Roman",
    "Trebuchet MS", "Verdana",
  ],
  macos: [
    "Arial", "Avenir", "Courier New", "Georgia", "Helvetica",
    "Helvetica Neue", "Lucida Grande", "Menlo", "Monaco",
    "Palatino", "Times", "Times New Roman", "Trebuchet MS",
    "Verdana",
  ],
  linux: [
    "Arial", "Courier New", "DejaVu Sans", "DejaVu Serif",
    "Georgia", "Liberation Sans", "Liberation Serif", "Noto Sans",
    "Noto Sans CJK SC", "Times New Roman", "Ubuntu", "Verdana",
  ],
};

/** Minimum measurable core fonts per persona platform. */
export const MIN_CORE_FONTS: Record<string, number> = {
  windows: 12,
  macos: 8,
  linux: 8,
};

/** Union of every persona's probe families (the probe list). */
export const ALL_CORE_FONT_PROBES: readonly string[] = [
  ...new Set(Object.values(CORE_FONT_PROBES).flat()),
];

/** The core-font selfcheck item for one persona platform. */
export function checkCoreFonts(
  platform: string,
  measurable: readonly string[],
): SelfcheckResult {
  const key = CORE_FONT_PROBES[platform] ? platform : "windows";
  const probes = CORE_FONT_PROBES[key]!;
  const present = new Set(measurable);
  const found = probes.filter((family) => present.has(family));
  const floor = MIN_CORE_FONTS[key]!;
  const detail =
    `${found.length}/${probes.length} core fonts measurable ` +
    `for ${key} (floor ${floor})`;
  return found.length >= floor
    ? { status: "pass", detail }
    : { status: "fail", detail };
}

// ----------------------------------------------------------------
// WebGL pair (A5)

export interface WebGlProbe {
  vendor: string | null;
  renderer: string | null;
  caps: Partial<GpuCaps> & { maxViewportDims?: number[] | null };
}

const CAP_KEYS: (keyof GpuCaps)[] = [
  "maxTextureSize",
  "maxCubeMapTextureSize",
  "maxRenderbufferSize",
  "maxVertexAttribs",
  "maxFragmentUniformVectors",
  "maxVertexUniformVectors",
  "maxVaryingVectors",
  "maxCombinedTextureImageUnits",
  "maxTextureImageUnits",
  "maxVertexTextureImageUnits",
  "maxAnisotropy",
];

/**
 * The webgl selfcheck item: the probed vendor/renderer strings
 * and capability values must equal the persona's pinned pair —
 * the exact inconsistency (real card name, software caps) this
 * check exists to catch.
 */
export function checkWebGlPair(
  probe: WebGlProbe | null,
  persona: GpuPersona,
): SelfcheckResult {
  if (!probe || !probe.vendor || !probe.renderer) {
    return { status: "warn", detail: "WebGL unavailable to probe" };
  }
  const problems: string[] = [];
  if (probe.vendor !== persona.vendor) {
    problems.push(`vendor "${probe.vendor}" != persona`);
  }
  if (probe.renderer !== persona.renderer) {
    problems.push(`renderer "${probe.renderer}" != persona`);
  }
  for (const key of CAP_KEYS) {
    const value = probe.caps[key];
    if (typeof value === "number" && value !== persona.caps[key]) {
      problems.push(`${key} ${value} != persona ${persona.caps[key]}`);
    }
  }
  const dims = probe.caps.maxViewportDims;
  if (Array.isArray(dims) && dims.length >= 2) {
    if (
      dims[0] !== persona.caps.maxViewportWidth ||
      dims[1] !== persona.caps.maxViewportHeight
    ) {
      problems.push(
        `maxViewportDims ${dims[0]}x${dims[1]} != persona ` +
          `${persona.caps.maxViewportWidth}x${persona.caps.maxViewportHeight}`,
      );
    }
  }
  return problems.length
    ? { status: "fail", detail: problems.join("; ") }
    : {
        status: "pass",
        detail: `strings and caps match persona (${persona.renderer})`,
      };
}

// ----------------------------------------------------------------
// Screen coherence

/** The page's screen and viewport readings (screen.* / window.inner*). */
export interface ScreenProbe {
  width: number;
  height: number;
  availWidth: number;
  availHeight: number;
  innerWidth: number;
  innerHeight: number;
}

/**
 * The screen selfcheck item: the launch pins the engine's
 * reported screen to the framebuffer (the profile's effective
 * screen — ADR-0056), so the probed screen must equal that pinned
 * value exactly, the available height must be the full height or
 * the height minus the 40px taskbar the pin reserves, and the
 * viewport must fit inside the screen. The last two are permanent
 * hard assertions: a viewport larger than its screen
 * (innerWidth > screen.width) is a geometry no real machine
 * produces, and it is exactly what an unpinned persona draw
 * reported while the framebuffer ran at the profile's screen.
 */
export function checkScreenCoherence(
  probe: ScreenProbe | null,
  expected: { width: number; height: number },
): SelfcheckResult {
  if (
    !probe ||
    !(probe.width > 0) ||
    !(probe.height > 0) ||
    !(probe.innerWidth > 0) ||
    !(probe.innerHeight > 0)
  ) {
    return { status: "warn", detail: "screen readings unavailable" };
  }
  const problems: string[] = [];
  if (probe.width !== expected.width || probe.height !== expected.height) {
    problems.push(
      `screen ${probe.width}x${probe.height} != pinned launch screen ` +
        `${expected.width}x${expected.height}`,
    );
  }
  if (
    probe.availHeight !== probe.height &&
    probe.availHeight !== probe.height - 40
  ) {
    problems.push(
      `availHeight ${probe.availHeight} not in ` +
        `{${probe.height}, ${probe.height - 40}}`,
    );
  }
  if (probe.innerWidth > probe.width) {
    problems.push(
      `innerWidth ${probe.innerWidth} > screen.width ${probe.width} ` +
        `(impossible geometry)`,
    );
  }
  if (probe.innerHeight > probe.height) {
    problems.push(
      `innerHeight ${probe.innerHeight} > screen.height ${probe.height} ` +
        `(impossible geometry)`,
    );
  }
  if (problems.length > 0) {
    return { status: "fail", detail: problems.join("; ") };
  }
  return {
    status: "pass",
    detail:
      `screen ${probe.width}x${probe.height} == launch screen; ` +
      `avail ${probe.availWidth}x${probe.availHeight}; ` +
      `inner ${probe.innerWidth}x${probe.innerHeight} within screen`,
  };
}

// ----------------------------------------------------------------
// Page probe

export interface FingerprintProbe {
  userAgent: string;
  uaChFullVersion: string;
  webgl: WebGlProbe | null;
  /** Core-font families (of ALL_CORE_FONT_PROBES) that measure. */
  fonts: string[];
  /** Screen and viewport readings (screen coherence item). */
  screen: ScreenProbe | null;
}

/**
 * The page-side probe expression, evaluated by the selfcheck
 * channel on a real http(s) page of the running profile. Returns
 * a FingerprintProbe-shaped value. Kept free of template-hostile
 * sequences; the font list is embedded as JSON.
 */
export function fingerprintProbeScript(): string {
  const families = JSON.stringify(ALL_CORE_FONT_PROBES);
  return `(async () => {
  const out = { userAgent: "", uaChFullVersion: "", webgl: null, fonts: [], screen: null };
  try { out.userAgent = navigator.userAgent || ""; } catch {}
  try {
    out.screen = {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  } catch {}
  try {
    if (navigator.userAgentData &&
        navigator.userAgentData.getHighEntropyValues) {
      const h = await navigator.userAgentData.getHighEntropyValues(
        ["fullVersionList"]);
      const list = h.fullVersionList || [];
      const primary = list.find((b) => b.brand === "Google Chrome") ||
        list.find((b) => b.brand === "Chromium") || list[0];
      if (primary) out.uaChFullVersion = primary.version || "";
    }
  } catch {}
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ||
      canvas.getContext("webgl");
    if (gl) {
      const gp = (p) => {
        try { const v = gl.getParameter(p); return v; }
        catch { return null; }
      };
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      let anisotropy = null;
      const anisoExt = gl.getExtension(
        "EXT_texture_filter_anisotropic");
      if (anisoExt) {
        anisotropy = gp(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      }
      const dims = gp(0x0D3A);
      out.webgl = {
        vendor: dbg ? gp(dbg.UNMASKED_VENDOR_WEBGL) : gp(gl.VENDOR),
        renderer: dbg ? gp(dbg.UNMASKED_RENDERER_WEBGL)
          : gp(gl.RENDERER),
        caps: {
          maxTextureSize: gp(0x0D33),
          maxCubeMapTextureSize: gp(0x851C),
          maxRenderbufferSize: gp(0x84E8),
          maxViewportDims: dims ? Array.from(dims) : null,
          maxVertexAttribs: gp(0x8869),
          maxFragmentUniformVectors: gp(0x8DFD),
          maxVertexUniformVectors: gp(0x8DFB),
          maxVaryingVectors: gp(0x8DFC),
          maxCombinedTextureImageUnits: gp(0x8B4D),
          maxTextureImageUnits: gp(0x8872),
          maxVertexTextureImageUnits: gp(0x8B4C),
          maxAnisotropy: anisotropy,
        },
      };
    }
  } catch {}
  try {
    const families = ${families};
    const text = "mmmmmmmmmmlliWwWw0123456789";
    const ctx = document.createElement("canvas").getContext("2d");
    const bases = {};
    for (const base of ["monospace", "sans-serif", "serif"]) {
      ctx.font = "12px " + base;
      bases[base] = ctx.measureText(text).width;
    }
    for (const family of families) {
      for (const base of ["monospace", "sans-serif", "serif"]) {
        ctx.font = "12px \\"" + family + "\\", " + base;
        if (ctx.measureText(text).width !== bases[base]) {
          out.fonts.push(family);
          break;
        }
      }
    }
  } catch {}
  return out;
})()`;
}
