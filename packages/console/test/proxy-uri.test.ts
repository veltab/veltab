import { describe, expect, test } from "bun:test";
import { defaultProxyPort, parseProxyUriParts } from "../src/proxy-uri";

describe("parseProxyUriParts", () => {
  test("splits a full socks5 URI with credentials", () => {
    expect(parseProxyUriParts("socks5://alice:s3cret@136.162.193.76:50101")).toEqual({
      protocol: "socks5",
      host: "136.162.193.76",
      port: 50101,
      username: "alice",
      password: "s3cret",
    });
  });

  test("keeps socks5h as its own protocol", () => {
    expect(parseProxyUriParts("socks5h://gw.example.com:1080")?.protocol).toBe("socks5h");
  });

  test("supports http and https URIs without credentials", () => {
    expect(parseProxyUriParts("http://proxy.example.com:8080")).toEqual({
      protocol: "http",
      host: "proxy.example.com",
      port: 8080,
      username: "",
      password: "",
    });
    expect(parseProxyUriParts("https://proxy.example.com:8443")?.protocol).toBe("https");
  });

  test("port is null when the URI omits it", () => {
    expect(parseProxyUriParts("socks5://10.0.0.8")?.port).toBeNull();
    expect(defaultProxyPort("socks5")).toBe(1080);
    expect(defaultProxyPort("http")).toBe(8080);
  });

  test("percent-decodes credentials", () => {
    const parts = parseProxyUriParts("socks5://user%40corp:p%3Ass@host.example:1080");
    expect(parts?.username).toBe("user@corp");
    expect(parts?.password).toBe("p:ss");
  });

  test("unbrackets IPv6 hosts", () => {
    expect(parseProxyUriParts("socks5://[2001:db8::1]:1080")?.host).toBe("2001:db8::1");
  });

  test("trims surrounding whitespace", () => {
    expect(parseProxyUriParts("  socks5://host.example:1080  ")?.host).toBe("host.example");
  });

  test("rejects non-URIs and unsupported schemes", () => {
    expect(parseProxyUriParts("")).toBeNull();
    expect(parseProxyUriParts("host.example:1080")).toBeNull();
    expect(parseProxyUriParts("ftp://host.example:21")).toBeNull();
    expect(parseProxyUriParts("socks5://")).toBeNull();
    expect(parseProxyUriParts("not a uri://x")).toBeNull();
  });
});
