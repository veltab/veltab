import { describe, expect, test } from "bun:test";
import {
  checkCoreFonts,
  checkScreenCoherence,
  checkTlsExtensions,
  checkVersionTriad,
  checkWebGlPair,
  diffTlsExtensions,
  fingerprintProbeScript,
  ja4ExtensionSet,
  majorVersion,
  tlsExtensionName,
  versionFromUa,
  type ScreenProbe,
  type WebGlProbe,
} from "../src/fingerprint-checks";
import { gpuPersonaFor } from "../src/gpu-persona";

// A ClientHello extension list in wire order as captured from the
// pinned fingerprint build (2026-12-24 measurement): GREASE, SNI
// and ALPN present, padding present, and no trust_anchors.
const FINGERPRINT_BUILD_EXTENSIONS = [
  0x0a0a, 0x0000, 0x0010, 0x0017, 0xfe0d, 0x002b, 0x000d, 0x0005,
  0x0012, 0x001b, 0x0023, 0xff01, 0x000b, 0x000a, 0x44cd, 0x002d,
  0x0033, 0x0015,
];

describe("ja4ExtensionSet", () => {
  test("drops GREASE, SNI and ALPN, dedupes and sorts", () => {
    expect(
      ja4ExtensionSet([0x0033, 0x0a0a, 0x0000, 0x0010, 0x0033, 0x0005]),
    ).toEqual([0x0005, 0x0033]);
  });
});

describe("tls extension diff (A3)", () => {
  test("names trust_anchors as the missing extension", () => {
    const diff = diffTlsExtensions(FINGERPRINT_BUILD_EXTENSIONS, "151");
    expect(diff.baseline).not.toBeNull();
    expect(diff.missing).toEqual([{ code: 0x00b6, name: "trust_anchors" }]);
    // Padding is beyond the baseline: reported, never a failure.
    expect(diff.extra).toEqual([{ code: 0x0015, name: "padding" }]);
  });

  test("check fails with the missing extension named", () => {
    const result = checkTlsExtensions(FINGERPRINT_BUILD_EXTENSIONS, "151");
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("trust_anchors (0x00b6)");
  });

  test("check passes when the full baseline is observed", () => {
    const observed = [...FINGERPRINT_BUILD_EXTENSIONS, 0x00b6];
    expect(checkTlsExtensions(observed, "151").status).toBe("pass");
  });

  test("unknown version degrades to warn, never fail", () => {
    const result = checkTlsExtensions(FINGERPRINT_BUILD_EXTENSIONS, "999");
    expect(result.status).toBe("warn");
    expect(diffTlsExtensions([], "999").baseline).toBeNull();
  });

  test("extension names resolve, unknown codes fall back to hex", () => {
    expect(tlsExtensionName(0x00b6)).toBe("trust_anchors");
    expect(tlsExtensionName(0xca34)).toBe("0xca34");
  });
});

describe("version triad (A1)", () => {
  test("passes when binary, UA-CH and UA versions agree", () => {
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "151.0.7922.108",
      uaVersion: "151.0.7922.108",
    });
    expect(result.status).toBe("pass");
  });

  test("fails on the historical seed-table mismatch", () => {
    // The measured pre-fix state: binary 150.0.7871.186 while the
    // seed-drawn UA-CH full version read 150.0.7871.125.
    const result = checkVersionTriad({
      binary: "150.0.7871.186",
      uaChFullVersion: "150.0.7871.125",
      uaVersion: "150.0.7871.186",
    });
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("150.0.7871.125");
  });

  test("passes with stock Chrome's reduced UA string", () => {
    // UA reduction: the UA string reads <major>.0.0.0 while the
    // UA-CH full version carries the binary's exact version.
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "151.0.7922.108",
      uaVersion: "151.0.0.0",
    });
    expect(result.status).toBe("pass");
  });

  test("fails when the UA-CH full version drifts from the binary", () => {
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "151.0.7922.109",
      uaVersion: "151.0.0.0",
    });
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("151.0.7922.109");
  });

  test("fails on a full-length UA version that is not the binary's", () => {
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "151.0.7922.108",
      uaVersion: "151.0.7922.109",
    });
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("151.0.7922.109");
  });

  test("fails on a reduced UA string of the wrong major", () => {
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "151.0.7922.108",
      uaVersion: "150.0.0.0",
    });
    expect(result.status).toBe("fail");
  });

  test("incomplete readings warn instead of failing", () => {
    const result = checkVersionTriad({
      binary: "151.0.7922.108",
      uaChFullVersion: "",
      uaVersion: "151.0.7922.108",
    });
    expect(result.status).toBe("warn");
  });

  test("UA parsing helpers", () => {
    const ua =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/151.0.7922.108 Safari/537.36";
    expect(versionFromUa(ua)).toBe("151.0.7922.108");
    expect(majorVersion("151.0.7922.108")).toBe("151");
    expect(versionFromUa("Mozilla/5.0")).toBe("");
  });
});

describe("core fonts (A4)", () => {
  test("passes at the persona floor", () => {
    const measurable = [
      "Arial", "Calibri", "Cambria", "Consolas", "Courier New",
      "Georgia", "Impact", "Segoe UI", "Tahoma", "Times New Roman",
      "Trebuchet MS", "Verdana",
    ];
    expect(checkCoreFonts("windows", measurable).status).toBe("pass");
  });

  test("fails on the pre-fix minimal container font set", () => {
    const measurable = ["Liberation Sans", "DejaVu Sans"];
    const result = checkCoreFonts("windows", measurable);
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("floor 12");
  });

  test("unknown platform falls back to the windows table", () => {
    expect(checkCoreFonts("haiku", []).detail).toContain("windows");
  });
});

describe("webgl pair (A5)", () => {
  const persona = gpuPersonaFor(7, "windows");

  function probeFromPersona(): WebGlProbe {
    return {
      vendor: persona.vendor,
      renderer: persona.renderer,
      caps: {
        ...persona.caps,
        maxViewportDims: [
          persona.caps.maxViewportWidth,
          persona.caps.maxViewportHeight,
        ],
      },
    };
  }

  test("passes when strings and caps match the persona", () => {
    expect(checkWebGlPair(probeFromPersona(), persona).status).toBe(
      "pass",
    );
  });

  test("fails when caps are the software renderer's under a real card", () => {
    // The measured inconsistency: RX 6600 strings, SwiftShader caps.
    const probe = probeFromPersona();
    probe.caps.maxTextureSize = 8192;
    const result = checkWebGlPair(probe, persona);
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("maxTextureSize 8192");
  });

  test("warns when WebGL cannot be probed", () => {
    expect(checkWebGlPair(null, persona).status).toBe("warn");
  });
});

describe("gpu persona caps", () => {
  test("every persona pins a real-hardware texture ceiling", () => {
    for (const platform of ["windows", "linux", "macos"]) {
      for (let seed = 0; seed < 16; seed++) {
        const persona = gpuPersonaFor(seed, platform);
        // No persona may ship the SwiftShader ceiling (8192).
        expect(persona.caps.maxTextureSize).toBe(16384);
        expect(persona.caps.maxCubeMapTextureSize).toBe(16384);
        expect(persona.caps.maxAnisotropy).toBeGreaterThan(0);
      }
    }
  });
});

describe("fingerprintProbeScript", () => {
  test("embeds the union core-font probe list", () => {
    const script = fingerprintProbeScript();
    expect(script).toContain("getHighEntropyValues");
    expect(script).toContain('"Segoe UI"');
    expect(script).toContain('"Helvetica Neue"');
    expect(script).toContain('"Noto Sans CJK SC"');
  });

  test("collects the screen coherence readings", () => {
    const script = fingerprintProbeScript();
    expect(script).toContain("screen.availHeight");
    expect(script).toContain("window.innerWidth");
  });
});

describe("screen coherence", () => {
  const expected = { width: 1920, height: 1080 };
  const coherent: ScreenProbe = {
    width: 1920,
    height: 1080,
    availWidth: 1920,
    availHeight: 1040,
    innerWidth: 1905,
    innerHeight: 953,
  };

  test("passes when the reported screen is the pinned launch screen", () => {
    expect(checkScreenCoherence(coherent, expected).status).toBe("pass");
  });

  test("passes with a full-height avail (no taskbar reserved)", () => {
    expect(
      checkScreenCoherence({ ...coherent, availHeight: 1080 }, expected)
        .status,
    ).toBe("pass");
  });

  test("fails when the reported screen is the unpinned persona draw", () => {
    const result = checkScreenCoherence(
      {
        width: 1600,
        height: 900,
        availWidth: 1600,
        availHeight: 860,
        innerWidth: 1905,
        innerHeight: 953,
      },
      expected,
    );
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("1600x900");
    expect(result.detail).toContain("impossible geometry");
  });

  test("fails on a viewport wider than its screen even when sizes match", () => {
    const result = checkScreenCoherence(
      { ...coherent, innerWidth: 1921 },
      expected,
    );
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("innerWidth 1921 > screen.width 1920");
  });

  test("fails on an availHeight outside {height, height - 40}", () => {
    const result = checkScreenCoherence(
      { ...coherent, availHeight: 1000 },
      expected,
    );
    expect(result.status).toBe("fail");
    expect(result.detail).toContain("availHeight 1000");
  });

  test("warns when the probe produced no screen readings", () => {
    expect(checkScreenCoherence(null, expected).status).toBe("warn");
  });
});
