import { describe, expect, test } from "bun:test";
import { PROXY_PROTOCOLS, parseProxyUri } from "../src/proxy";
import { DEVICE_KINDS, deviceKind } from "../src/device";
import { engineDescriptor } from "../src/engines";

describe("proxy protocol registry", () => {
  test("socks4 is a first-class protocol end to end", () => {
    expect(PROXY_PROTOCOLS.map((p) => p.scheme)).toContain("socks4");
    const parsed = parseProxyUri("socks4://alice@proxy.example.com:1080");
    expect(parsed.protocol.upstream).toBe("socks4");
    expect(parsed.uri.hostname).toBe("proxy.example.com");
  });

  test("unknown schemes are rejected", () => {
    expect(() => parseProxyUri("ftp://proxy.example.com")).toThrow(
      "unsupported proxy scheme",
    );
  });
});

describe("device kind descriptors", () => {
  test("browser kind carries image + screen channel + engine automation", () => {
    const kind = deviceKind("browser");
    expect(kind).toBeDefined();
    expect(DEVICE_KINDS.browser?.screen.service).toBe("kasmvnc");
    expect(DEVICE_KINDS.browser?.automation).toBe("engine");
    expect(kind!.image("chromium")).toContain("chromium");
    expect(kind!.image("firefox")).toContain("firefox");
    expect(engineDescriptor("firefox").readinessService).toBe("bridgeWs");
  });
});
