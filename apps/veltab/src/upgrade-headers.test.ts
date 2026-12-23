import { describe, expect, test } from "bun:test";
import { upstreamUpgradeHeaders } from "./upgrade-headers";

const handshake: Record<string, string> = {
  host: "localhost:8080",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  "sec-websocket-protocol": "binary",
  "sec-websocket-version": "13",
  origin: "http://localhost:8080",
};

describe("upstreamUpgradeHeaders", () => {
  test("forwards the websocket negotiation headers and host", () => {
    const headers = upstreamUpgradeHeaders("kasmvnc", handshake, {});
    expect(headers["sec-websocket-key"]).toBe("dGhlIHNhbXBsZSBub25jZQ==");
    expect(headers["sec-websocket-protocol"]).toBe("binary");
    expect(headers["sec-websocket-version"]).toBe("13");
    expect(headers.host).toBe("localhost:8080");
  });

  test("keeps injected extra headers such as KasmVNC authorization", () => {
    const headers = upstreamUpgradeHeaders("kasmvnc", handshake, {
      authorization: "Basic dmVsdGFiOnNlY3JldA==",
    });
    expect(headers.authorization).toBe("Basic dmVsdGFiOnNlY3JldA==");
  });

  test("does not forward unrelated caller headers", () => {
    const headers = upstreamUpgradeHeaders("kasmvnc", {
      ...handshake,
      cookie: "session=secret",
      referer: "http://localhost:8080/dash",
    }, {});
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
  });

  test("kasmvnc forwards the caller's Origin", () => {
    const headers = upstreamUpgradeHeaders("kasmvnc", handshake, {});
    expect(headers.origin).toBe("http://localhost:8080");
  });

  test("kasmvnc synthesizes a loopback Origin when the caller sent none", () => {
    const { origin: _dropped, ...withoutOrigin } = handshake;
    const headers = upstreamUpgradeHeaders("kasmvnc", withoutOrigin, {});
    expect(headers.origin).toBe("http://127.0.0.1:6901");
  });

  test("kasmvnc synthesizes a loopback Origin when the caller's is empty", () => {
    const headers = upstreamUpgradeHeaders("kasmvnc", {
      ...handshake,
      origin: "",
    }, {});
    expect(headers.origin).toBe("http://127.0.0.1:6901");
  });

  test("cdp never forwards an Origin (CDP rejects handshakes carrying one)", () => {
    const headers = upstreamUpgradeHeaders("cdp", handshake, {});
    expect(headers.origin).toBeUndefined();
    expect(headers["sec-websocket-key"]).toBe("dGhlIHNhbXBsZSBub25jZQ==");
  });

  test("camera and bridgeWs never forward an Origin", () => {
    for (const service of ["camera", "bridgeWs"] as const) {
      const headers = upstreamUpgradeHeaders(service, handshake, {});
      expect(headers.origin).toBeUndefined();
    }
  });

  test("host falls back to localhost when the caller sent none", () => {
    const { host: _dropped, ...withoutHost } = handshake;
    const headers = upstreamUpgradeHeaders("cdp", withoutHost, {});
    expect(headers.host).toBe("localhost");
  });
});
