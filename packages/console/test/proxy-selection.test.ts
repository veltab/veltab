import { describe, expect, test } from "bun:test";
import type { ProxyInfo } from "../src/adapter";
import {
  defaultProxyPickerValue,
  knownExitCalibration,
  proxyCheckGate,
  proxyExitPlace,
  proxyInputFromUri,
  recordedExit,
  resolveCreateProxy,
  IDLE_PROXY_CHECK,
  type ProxyUriCheckState,
} from "../src/proxy-selection";

const proxyRow: ProxyInfo = {
  id: "prx_1",
  displayName: "US residential",
  protocol: "socks5",
  host: "proxy.example.com",
  port: 1080,
  address: "proxy.example.com:1080",
  region: null,
  exitIp: "203.0.113.7",
  exitCountry: "United States",
  exitRegion: null,
  exitCity: "New York",
  exitTimezone: "America/New_York",
  exitLanguage: "en-US",
  note: "",
  hasAuth: true,
  status: "ok",
  latencyMs: 120,
  lastCheckedAt: "2026-12-30T00:00:00Z",
  lastError: null,
  profiles: [],
  createTime: "2026-12-23T00:00:00Z",
  updateTime: "2026-12-23T00:00:00Z",
};

describe("defaultProxyPickerValue", () => {
  test("preselected library entry wins", () => {
    expect(
      defaultProxyPickerValue({
        libraryAvailable: true,
        libraryCount: 3,
        preselectedProxyId: "prx_9",
      }),
    ).toEqual({ kind: "library", proxyId: "prx_9" });
  });

  test("non-empty library defaults to library mode with the first row selected", () => {
    expect(
      defaultProxyPickerValue({
        libraryAvailable: true,
        libraryCount: 2,
        firstProxyId: "prx_1",
      }),
    ).toEqual({ kind: "library", proxyId: "prx_1" });
  });

  test("empty or unavailable library defaults to paste mode", () => {
    expect(
      defaultProxyPickerValue({ libraryAvailable: true, libraryCount: 0 }),
    ).toEqual({ kind: "manual", uri: "", saveToLibrary: false });
    expect(
      defaultProxyPickerValue({ libraryAvailable: false, libraryCount: 5 }),
    ).toEqual({ kind: "manual", uri: "", saveToLibrary: false });
  });
});

describe("proxyExitPlace", () => {
  test("country · city first, region as fallback, null when unknown", () => {
    expect(proxyExitPlace(proxyRow)).toBe("United States · New York");
    expect(
      proxyExitPlace({ ...proxyRow, exitCountry: null, exitCity: null, region: "US · LA" }),
    ).toBe("US · LA");
    expect(
      proxyExitPlace({ ...proxyRow, exitCountry: null, exitCity: null, region: null }),
    ).toBeNull();
  });
});

describe("recordedExit", () => {
  const uncheckedRow: ProxyInfo = {
    ...proxyRow,
    exitIp: null,
    exitCountry: null,
    exitCity: null,
    exitTimezone: null,
    exitLanguage: null,
  };

  test("bound entry with a recorded exit yields its place and parts", () => {
    expect(recordedExit({ proxyId: "prx_1", region: "US" }, [proxyRow])).toEqual({
      place: "United States · New York",
      parts: ["203.0.113.7", "America/New_York"],
    });
  });

  test("bound entry without a recorded exit falls back to the profile region", () => {
    expect(recordedExit({ proxyId: "prx_1", region: "US · LA" }, [uncheckedRow])).toEqual({
      place: "US · LA",
      parts: [],
    });
    expect(recordedExit({ proxyId: "prx_1" }, [uncheckedRow])).toBeNull();
  });

  test("unbound profile yields its region alone, or null without one", () => {
    expect(recordedExit({ proxyId: null, region: "DE · Berlin" }, [proxyRow])).toEqual({
      place: "DE · Berlin",
      parts: [],
    });
    expect(recordedExit({ region: "DE · Berlin" }, [])).toEqual({
      place: "DE · Berlin",
      parts: [],
    });
    expect(recordedExit({}, [proxyRow])).toBeNull();
  });

  test("an id missing from the library is treated as unbound", () => {
    expect(recordedExit({ proxyId: "prx_gone", region: "US" }, [proxyRow])).toEqual({
      place: "US",
      parts: [],
    });
    expect(recordedExit({ proxyId: "prx_gone" }, [proxyRow])).toBeNull();
  });

  test("partial exits: place falls back to the entry region, then the profile region", () => {
    expect(
      recordedExit({ proxyId: "prx_1", region: "US" }, [
        { ...proxyRow, exitCountry: null, exitCity: null, region: "US · LA" },
      ]),
    ).toEqual({ place: "US · LA", parts: ["203.0.113.7", "America/New_York"] });
    expect(
      recordedExit({ proxyId: "prx_1", region: "US" }, [
        { ...proxyRow, exitCountry: null, exitCity: null, region: null },
      ]),
    ).toEqual({ place: "US", parts: ["203.0.113.7", "America/New_York"] });
  });

  test("missing ip/timezone are left out of the parts", () => {
    expect(
      recordedExit({ proxyId: "prx_1" }, [
        { ...proxyRow, exitIp: null, exitTimezone: null },
      ]),
    ).toEqual({ place: "United States · New York", parts: [] });
  });
});

describe("knownExitCalibration", () => {
  test("library entry with a recorded exit yields tz/lang", () => {
    expect(
      knownExitCalibration(
        { kind: "library", proxyId: "prx_1" },
        [proxyRow],
        IDLE_PROXY_CHECK,
      ),
    ).toEqual({ timezone: "America/New_York", language: "en-US" });
  });

  test("library entry without a recorded exit yields null", () => {
    expect(
      knownExitCalibration(
        { kind: "library", proxyId: "prx_1" },
        [{ ...proxyRow, exitTimezone: null, exitLanguage: null }],
        IDLE_PROXY_CHECK,
      ),
    ).toBeNull();
  });

  test("manual mode needs a successful check for the current URI", () => {
    const check: ProxyUriCheckState = {
      uri: "socks5://proxy.example.com:1080",
      status: "ok",
      result: {
        ok: true,
        geo: { timezone: "Europe/Berlin", lang: "de-DE" },
      },
    };
    expect(
      knownExitCalibration(
        { kind: "manual", uri: "socks5://proxy.example.com:1080", saveToLibrary: false },
        [],
        check,
      ),
    ).toEqual({ timezone: "Europe/Berlin", language: "de-DE" });
    // URI edited after the check: the result no longer applies.
    expect(
      knownExitCalibration(
        { kind: "manual", uri: "socks5://other.example.com:1080", saveToLibrary: false },
        [],
        check,
      ),
    ).toBeNull();
  });

  test("direct mode never claims a calibration", () => {
    expect(knownExitCalibration({ kind: "direct" }, [proxyRow], IDLE_PROXY_CHECK)).toBeNull();
  });
});

describe("proxyCheckGate (soft intercept)", () => {
  const failedCheck: ProxyUriCheckState = {
    uri: "socks5://dead.example.com:1080",
    status: "failed",
    result: { ok: false, error: "connect timeout" },
  };
  const manual = {
    kind: "manual",
    uri: "socks5://dead.example.com:1080",
    saveToLibrary: false,
  } as const;

  test("first submit after a failed check is blocked with the failed URI", () => {
    expect(
      proxyCheckGate({ value: manual, check: failedCheck, warnedUri: null }),
    ).toEqual({ blocked: true, failedUri: "socks5://dead.example.com:1080" });
  });

  test("second submit for the warned URI goes through", () => {
    expect(
      proxyCheckGate({
        value: manual,
        check: failedCheck,
        warnedUri: "socks5://dead.example.com:1080",
      }),
    ).toEqual({ blocked: false, failedUri: "socks5://dead.example.com:1080" });
  });

  test("editing the URI resets the gate (warning was for the old text)", () => {
    expect(
      proxyCheckGate({
        value: { ...manual, uri: "socks5://other.example.com:1080" },
        check: failedCheck,
        warnedUri: "socks5://dead.example.com:1080",
      }),
    ).toEqual({ blocked: false, failedUri: null });
  });

  test("no gate without a failed check, or outside manual mode", () => {
    expect(
      proxyCheckGate({ value: manual, check: IDLE_PROXY_CHECK, warnedUri: null }),
    ).toEqual({ blocked: false, failedUri: null });
    expect(
      proxyCheckGate({
        value: { kind: "direct" },
        check: failedCheck,
        warnedUri: null,
      }),
    ).toEqual({ blocked: false, failedUri: null });
  });
});

describe("proxyInputFromUri", () => {
  test("splits a full URI into protocol/host/port/credentials", () => {
    expect(
      proxyInputFromUri("socks5://alice:s3cret@proxy.example.com:1080", "shop-01"),
    ).toEqual({
      displayName: "shop-01",
      protocol: "socks5",
      host: "proxy.example.com",
      port: 1080,
      username: "alice",
      password: "s3cret",
    });
  });

  test("fills the conventional port and omits absent credentials", () => {
    expect(proxyInputFromUri("http://proxy.example.com", "shop-01")).toEqual({
      displayName: "shop-01",
      protocol: "http",
      host: "proxy.example.com",
      port: 8080,
    });
  });

  test("returns null for unparseable input", () => {
    expect(proxyInputFromUri("not a proxy", "shop-01")).toBeNull();
    expect(proxyInputFromUri("ftp://proxy.example.com", "shop-01")).toBeNull();
  });
});

describe("resolveCreateProxy", () => {
  test("library selection binds by id; no selection sends nothing", async () => {
    await expect(
      resolveCreateProxy({ kind: "library", proxyId: "prx_1" }, undefined, "n"),
    ).resolves.toEqual({ proxyId: "prx_1" });
    await expect(
      resolveCreateProxy({ kind: "library", proxyId: null }, undefined, "n"),
    ).resolves.toEqual({});
  });

  test("manual URI passes through raw; direct sends nothing", async () => {
    await expect(
      resolveCreateProxy(
        { kind: "manual", uri: " socks5://proxy.example.com:1080 ", saveToLibrary: false },
        undefined,
        "n",
      ),
    ).resolves.toEqual({ proxyUri: "socks5://proxy.example.com:1080" });
    await expect(resolveCreateProxy({ kind: "direct" }, undefined, "n")).resolves.toEqual({});
  });

  test("save-to-library creates the entry first and binds its id", async () => {
    const seen: unknown[] = [];
    const createProxy = async (input: never) => {
      seen.push(input);
      return { ...proxyRow, id: "prx_new" };
    };
    await expect(
      resolveCreateProxy(
        {
          kind: "manual",
          uri: "socks5://alice:s3cret@proxy.example.com:1080",
          saveToLibrary: true,
        },
        createProxy as never,
        "shop-01",
      ),
    ).resolves.toEqual({ proxyId: "prx_new" });
    expect(seen).toEqual([
      {
        displayName: "shop-01",
        protocol: "socks5",
        host: "proxy.example.com",
        port: 1080,
        username: "alice",
        password: "s3cret",
      },
    ]);
  });

  test("a createProxy failure propagates so the create aborts", async () => {
    const createProxy = async () => {
      throw new Error("library full");
    };
    await expect(
      resolveCreateProxy(
        { kind: "manual", uri: "socks5://proxy.example.com:1080", saveToLibrary: true },
        createProxy as never,
        "shop-01",
      ),
    ).rejects.toThrow("library full");
  });
});
