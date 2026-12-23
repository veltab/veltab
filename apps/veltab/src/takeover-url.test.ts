import { describe, expect, test } from "bun:test";
import { kasmSocketPath, takeoverPageUrl } from "./takeover-url";

describe("takeover page url", () => {
  test("carries the session's websockify route as the client path", () => {
    const parsed = new URL(
      takeoverPageUrl("p1", "watch", "tok123"),
      "http://local",
    );
    expect(parsed.pathname).toBe("/takeover/p1/watch/tok123/");
    // The Kasm client reads `path` from the page URL's query
    // and prepends '/' when it builds the socket URL, so the
    // value must decode to the websockify route itself,
    // without a leading slash.
    expect(parsed.searchParams.get("path")).toBe(
      "takeover/p1/watch/tok123/websockify",
    );
  });

  test("path is encoded as a single query value", () => {
    expect(takeoverPageUrl("p1", "control", "tok123")).toBe(
      "/takeover/p1/control/tok123/?path=" +
        "takeover%2Fp1%2Fcontrol%2Ftok123%2Fwebsockify",
    );
  });

  test("socket path matches the wsUrl route the session issues", () => {
    expect(kasmSocketPath("p1", "watch", "tok123")).toBe(
      "takeover/p1/watch/tok123/websockify",
    );
  });
});
