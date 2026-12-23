import { describe, expect, test } from "bun:test";
import { kasmControlAuth, kasmWatchAuth } from "@veltab/gateway";
import type { Channel } from "@veltab/host";
import {
  proxyTakeoverHttp,
  takeoverUpstreamHeaders,
  type TakeoverHttpDeps,
} from "./takeover-http";

const KASM_PASSWORD = "control-secret";

function makeHarness(options?: { session?: boolean }) {
  const upstreamRequests: Request[] = [];
  const connectRefs: string[] = [];
  const tokenModes: string[] = [];
  const channel: Channel = {
    fetch: async (request) => {
      upstreamRequests.push(request);
      return new Response("KASM CLIENT MARKER", {
        status: 203,
        headers: { "content-type": "text/plain", "x-kasm": "yes" },
      });
    },
    socket: async () => {
      throw new Error("socket is not used by the HTTP proxy");
    },
  };
  const deps: TakeoverHttpDeps = {
    verifyToken: (token, mode) => {
      tokenModes.push(mode);
      if (token === "good-token") return { profileId: "p1" };
      if (token === "ghost-token") return { profileId: "ghost" };
      return null;
    },
    identify: () => (options?.session ? { username: "admin" } : null),
    getProfile: async (id) =>
      id === "p1" ? { kasmPassword: KASM_PASSWORD } : null,
    connect: async (ref) => {
      connectRefs.push(ref);
      return channel;
    },
  };
  return { deps, upstreamRequests, connectRefs, tokenModes };
}

describe("proxyTakeoverHttp", () => {
  test("authorized GET reaches the channel with path, query and watch auth", async () => {
    const { deps, upstreamRequests, connectRefs, tokenModes } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request(
        "http://local/takeover/p1/watch/good-token/?autoconnect=true&quality=6",
      ),
    );
    // The upstream response passes through untouched — and is
    // not the console SPA page the fallback used to serve.
    expect(response?.status).toBe(203);
    expect(response?.headers.get("x-kasm")).toBe("yes");
    expect(await response?.text()).toBe("KASM CLIENT MARKER");

    expect(connectRefs).toEqual(["fp-p1"]);
    expect(tokenModes).toEqual(["watch"]);
    expect(upstreamRequests.length).toBe(1);
    const upstream = new URL(upstreamRequests[0]!.url);
    expect(upstream.pathname).toBe("/");
    expect(upstream.search).toBe("?autoconnect=true&quality=6");
    expect(upstreamRequests[0]!.headers.get("authorization")).toBe(
      await kasmWatchAuth(KASM_PASSWORD),
    );
  });

  test("asset paths proxy through with the control auth in control mode", async () => {
    const { deps, upstreamRequests } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/control/good-token/app/ui.js"),
    );
    expect(response?.status).toBe(203);
    const upstream = new URL(upstreamRequests[0]!.url);
    expect(upstream.pathname).toBe("/app/ui.js");
    expect(upstreamRequests[0]!.headers.get("authorization")).toBe(
      kasmControlAuth(KASM_PASSWORD),
    );
  });

  test("the bare token root without a trailing slash maps to /", async () => {
    const { deps, upstreamRequests } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/watch/good-token"),
    );
    expect(response?.status).toBe(203);
    expect(new URL(upstreamRequests[0]!.url).pathname).toBe("/");
  });

  test("client headers cross, but host, cookie and referer do not", async () => {
    const { deps, upstreamRequests } = makeHarness();
    await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/watch/good-token/", {
        headers: {
          "user-agent": "test-browser",
          cookie: "fp_session=console-secret",
          referer: "http://local/takeover/p1/watch/good-token/",
          authorization: "Bearer console-api-key",
        },
      }),
    );
    const headers = upstreamRequests[0]!.headers;
    expect(headers.get("user-agent")).toBe("test-browser");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("referer")).toBeNull();
    expect(headers.get("authorization")).toBe(
      await kasmWatchAuth(KASM_PASSWORD),
    );
  });

  test("POST passes the method and body through", async () => {
    const { deps, upstreamRequests } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/watch/good-token/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hello: "kasm" }),
      }),
    );
    expect(response?.status).toBe(203);
    expect(upstreamRequests[0]!.method).toBe("POST");
    expect(await upstreamRequests[0]!.text()).toBe(
      JSON.stringify({ hello: "kasm" }),
    );
  });

  test("a bad token without a session is a plain 401 and never touches the channel", async () => {
    const { deps, upstreamRequests, connectRefs } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/watch/forged-token/"),
    );
    expect(response?.status).toBe(401);
    const body = (await response?.json()) as {
      error: { status: string };
    };
    expect(body.error.status).toBe("UNAUTHENTICATED");
    expect(connectRefs).toEqual([]);
    expect(upstreamRequests).toEqual([]);
  });

  test("a token issued for another profile is a 401 without a session", async () => {
    const { deps, connectRefs } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p2/watch/good-token/"),
    );
    expect(response?.status).toBe(401);
    expect(connectRefs).toEqual([]);
  });

  test("a bad token with a session identity is allowed, as in routeUpgrade", async () => {
    const { deps, upstreamRequests } = makeHarness({ session: true });
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/p1/watch/expired-token/"),
    );
    expect(response?.status).toBe(203);
    expect(upstreamRequests.length).toBe(1);
  });

  test("an unknown profile with a valid token is a plain 404", async () => {
    const { deps, connectRefs } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/takeover/ghost/watch/ghost-token/"),
    );
    expect(response?.status).toBe(404);
    const body = (await response?.json()) as {
      error: { status: string };
    };
    expect(body.error.status).toBe("NOT_FOUND");
    expect(connectRefs).toEqual([]);
  });

  test("a non-takeover path is not this handler's business", async () => {
    const { deps, connectRefs } = makeHarness();
    const response = await proxyTakeoverHttp(
      deps,
      new Request("http://local/v1/profiles"),
    );
    expect(response).toBeNull();
    expect(connectRefs).toEqual([]);
  });
});

describe("takeoverUpstreamHeaders", () => {
  test("drops host, cookie and referer and replaces authorization", () => {
    const incoming = new Headers({
      host: "localhost:8080",
      cookie: "fp_session=console-secret",
      referer: "http://localhost:8080/dash",
      authorization: "Bearer console-api-key",
      accept: "text/html",
    });
    const headers = takeoverUpstreamHeaders(incoming, "Basic a2FzbTpwYXNz");
    expect(headers.get("host")).toBeNull();
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("referer")).toBeNull();
    expect(headers.get("authorization")).toBe("Basic a2FzbTpwYXNz");
    expect(headers.get("accept")).toBe("text/html");
  });
});
