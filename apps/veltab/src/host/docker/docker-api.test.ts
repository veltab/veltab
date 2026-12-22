import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DockerApi, dockerContainerName } from "./docker-api";

describe("dockerContainerName", () => {
  test("cloud refs with a slash map to a valid docker name", () => {
    expect(dockerContainerName("user123/prf_abc")).toBe("user123-prf_abc");
  });
  test("plain self-hosted refs are unchanged", () => {
    expect(dockerContainerName("fp-prf_abc")).toBe("fp-prf_abc");
    expect(dockerContainerName("prf_abc")).toBe("prf_abc");
  });
  test("idempotent on its own output", () => {
    const once = dockerContainerName("user123/prf_abc");
    expect(dockerContainerName(once)).toBe(once);
  });
  test("never empty and never starts with a separator", () => {
    expect(dockerContainerName("/x")).toBe("x");
    expect(dockerContainerName("///")).toBe("veltab-instance");
  });
});

describe("DockerApi.inspect", () => {
  test("parses Config.Env into env", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veltab-docker-api-"));
    const socketPath = join(dir, "docker.sock");
    const server = createServer((request, response) => {
      if (request.url === "/v1.44/containers/fp-prf_abc/json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            Image: "img",
            State: { Running: true, StartedAt: "2026-01-01T00:00:00Z" },
            NetworkSettings: { Networks: { net: { IPAddress: "10.0.0.2" } } },
            Config: {
              Env: ["SNAPSHOT_TOKEN=tok=abc", "EMPTY=", "MALFORMED"],
            },
          }),
        );
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const api = new DockerApi(socketPath);
      const info = await api.inspect("fp-prf_abc");
      expect(info?.env).toEqual({ SNAPSHOT_TOKEN: "tok=abc", EMPTY: "" });
      const missing = await api.inspect("fp-prf_missing");
      expect(missing).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
