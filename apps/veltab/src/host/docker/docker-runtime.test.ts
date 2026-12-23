import { describe, expect, test } from "bun:test";

import type { InstanceSpec } from "@veltab/host";
import type { DockerApi, DockerContainerInfo, DockerCreateSpec } from "./docker-api";
import { DockerRuntime, pickContainerName } from "./docker-runtime";

describe("pickContainerName", () => {
  test("running self container returns the ref unchanged", () => {
    expect(pickContainerName("fp-prf_abc", { running: true }, new Map())).toBe("fp-prf_abc");
  });

  test("fp- ref resolves to a labeled running container name", () => {
    const labeled = new Map([["user123-prf_abc", { running: true }]]);
    expect(pickContainerName("fp-prf_abc", null, labeled)).toBe("user123-prf_abc");
  });

  test("stopped fp- twin never shadows a running labeled container", () => {
    const labeled = new Map([["user123-prf_abc", { running: true }]]);
    expect(pickContainerName("fp-prf_abc", { running: false }, labeled)).toBe(
      "user123-prf_abc",
    );
  });

  test("stopped fp- container with no running sibling stays addressed", () => {
    expect(pickContainerName("fp-prf_abc", { running: false }, new Map())).toBe("fp-prf_abc");
    const labeled = new Map([["old-prf_abc", { running: false }]]);
    expect(pickContainerName("fp-prf_abc", { running: false }, labeled)).toBe("fp-prf_abc");
  });

  test("fp- ref with no labeled container returns the ref", () => {
    expect(pickContainerName("fp-prf_abc", null, new Map())).toBe("fp-prf_abc");
  });

  test("non-fp ref returns the ref", () => {
    const labeled = new Map([["user123-prf_abc", { running: true }]]);
    expect(pickContainerName("user123/prf_abc", null, labeled)).toBe("user123/prf_abc");
    expect(pickContainerName("user123/prf_abc", { running: false }, labeled)).toBe(
      "user123/prf_abc",
    );
  });

  test("prefers a running entry when several label matches exist", () => {
    const labeled = new Map([
      ["old-prf_abc", { running: false }],
      ["live-prf_abc", { running: true }],
    ]);
    expect(pickContainerName("fp-prf_abc", null, labeled)).toBe("live-prf_abc");
  });

  test("falls back to a stopped labeled container when none are running", () => {
    const labeled = new Map([["old-prf_abc", { running: false }]]);
    expect(pickContainerName("fp-prf_abc", null, labeled)).toBe("old-prf_abc");
  });
});

function runtimeWithApi(api: Partial<DockerApi>): DockerRuntime {
  const runtime = new DockerRuntime({
    socketPath: "/nonexistent/docker.sock",
    network: "veltab-profiles",
    dataDir: "/tmp/veltab-test",
    memoryMb: 1024,
    cpus: 1,
    pidsLimit: 256,
  });
  (runtime as unknown as { api: Partial<DockerApi> }).api = api;
  return runtime;
}

function containerInfo(env: Record<string, string>): DockerContainerInfo {
  return {
    image: "img",
    running: true,
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: "",
    networkIps: {},
    labels: {},
    env,
  };
}

describe("DockerRuntime.start SNAPSHOT_TOKEN drift", () => {
  function startHarness(existing: DockerContainerInfo, runningAfterStart = existing.running) {
    let current: DockerContainerInfo | null = existing;
    const calls: string[] = [];
    const createdSpecs: DockerCreateSpec[] = [];
    const api: Partial<DockerApi> = {
      imageId: async () => "img",
      pull: async () => {},
      inspect: async () => current,
      remove: async () => {
        calls.push("remove");
        current = null;
      },
      create: async (spec) => {
        calls.push("create");
        createdSpecs.push(spec);
        const env: Record<string, string> = {};
        for (const entry of spec.env) {
          const eq = entry.indexOf("=");
          if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
        current = { ...containerInfo(env), running: false };
      },
      start: async () => {
        calls.push("start");
        if (current) current = { ...current, running: runningAfterStart };
      },
    };
    return { runtime: runtimeWithApi(api), calls, createdSpecs };
  }

  function specWith(env: Record<string, string>): InstanceSpec {
    return {
      ref: "fp-prf_abc",
      image: "img",
      env,
      labels: { "veltab.profile": "prf_abc" },
    };
  }

  test("recreates the container when the env token differs from the spec", async () => {
    const { runtime, calls, createdSpecs } = startHarness(
      containerInfo({ SNAPSHOT_TOKEN: "tok-old" }),
    );
    const instance = await runtime.start(specWith({ SNAPSHOT_TOKEN: "tok-new" }));
    expect(calls).toEqual(["remove", "create", "start"]);
    expect(createdSpecs).toHaveLength(1);
    expect(createdSpecs[0].env).toContain("SNAPSHOT_TOKEN=tok-new");
    expect(instance.ref).toBe("fp-prf_abc");
  });

  test("recreates when the existing container lacks the token but the spec has one", async () => {
    const { runtime, calls, createdSpecs } = startHarness(containerInfo({}));
    await runtime.start(specWith({ SNAPSHOT_TOKEN: "tok-new" }));
    expect(calls).toEqual(["remove", "create", "start"]);
    expect(createdSpecs[0].env).toContain("SNAPSHOT_TOKEN=tok-new");
  });

  test("does not recreate when the env token matches the spec", async () => {
    const existing = { ...containerInfo({ SNAPSHOT_TOKEN: "tok-same" }), running: false };
    const { runtime, calls } = startHarness(existing, true);
    await runtime.start(specWith({ SNAPSHOT_TOKEN: "tok-same" }));
    expect(calls).toEqual(["start"]);
  });

  test("does not recreate when neither side carries a token", async () => {
    const existing = { ...containerInfo({ FOO: "bar" }), running: false };
    const { runtime, calls } = startHarness(existing, true);
    await runtime.start(specWith({ OTHER: "value" }));
    expect(calls).toEqual(["start"]);
  });
});

describe("DockerRuntime.remove", () => {
  function removeHarness(labeled: Map<string, DockerContainerInfo>) {
    const removed: string[] = [];
    const volumes: string[] = [];
    const twin: DockerContainerInfo = {
      ...containerInfo({}),
      running: false,
    };
    const runtime = runtimeWithApi({
      inspect: async (name: string) => (name === "fp-prf_abc" ? twin : null),
      list: async () => labeled,
      remove: async (name: string) => {
        removed.push(name);
      },
      removeVolume: async (name: string) => {
        volumes.push(name);
      },
    });
    return { runtime, removed, volumes };
  }

  test("removes the labeled cloud-named container and the fp- twin before the volume", async () => {
    const labeled = new Map<string, DockerContainerInfo>([
      ["user123-prf_abc", { ...containerInfo({}), running: false }],
    ]);
    const { runtime, removed, volumes } = removeHarness(labeled);
    await runtime.remove("fp-prf_abc");
    expect(new Set(removed)).toEqual(new Set(["fp-prf_abc", "user123-prf_abc"]));
    expect(volumes).toEqual(["fp-data-prf_abc"]);
  });

  test("removes only the ref container when nothing is labeled", async () => {
    const { runtime, removed, volumes } = removeHarness(new Map());
    await runtime.remove("fp-prf_abc");
    expect(removed).toEqual(["fp-prf_abc"]);
    expect(volumes).toEqual(["fp-data-prf_abc"]);
  });

  test("keeps the volume when withData is false", async () => {
    const { runtime, removed, volumes } = removeHarness(new Map());
    await runtime.remove("fp-prf_abc", { withData: false });
    expect(removed).toEqual(["fp-prf_abc"]);
    expect(volumes).toEqual([]);
  });
});

describe("DockerRuntime.ensureNetwork", () => {
  test("creates the configured profile network", async () => {
    const calls: string[] = [];
    const runtime = runtimeWithApi({
      ensureNetwork: async (name: string) => {
        calls.push(name);
      },
    });
    await runtime.ensureNetwork();
    expect(calls).toEqual(["veltab-profiles"]);
  });

  test("propagates Docker failures instead of swallowing them", async () => {
    // The runtime stays honest; the bootstrap in main.ts owns
    // the log-and-continue policy for its fire-and-forget call,
    // so a rejected ensureNetwork must reach that caller.
    const runtime = runtimeWithApi({
      ensureNetwork: async () => {
        throw new Error("connect ENOENT /nonexistent/docker.sock");
      },
    });
    await expect(runtime.ensureNetwork()).rejects.toThrow("ENOENT");
  });
});

describe("DockerRuntime.refreshImages", () => {
  function refreshHarness(ids: Map<string, string>, failing = new Set<string>()) {
    const pulls: string[] = [];
    const runtime = runtimeWithApi({
      imageId: async (image: string) => ids.get(image) ?? "",
      pull: async (image: string) => {
        pulls.push(image);
        if (failing.has(image)) throw new Error("registry unreachable");
        ids.set(image, `sha256:new-${image}`);
      },
    });
    return { runtime, pulls };
  }

  test("reports a tag whose digest moved", async () => {
    const ids = new Map([["img-a", "sha256:old-img-a"]]);
    const { runtime, pulls } = refreshHarness(ids);
    const results = await runtime.refreshImages(["img-a"]);
    expect(pulls).toEqual(["img-a"]);
    expect(results).toEqual([{ image: "img-a", updated: true }]);
  });

  test("reports no update when the digest is unchanged", async () => {
    const ids = new Map([["img-a", "sha256:same"]]);
    const runtime = runtimeWithApi({
      imageId: async (image: string) => ids.get(image) ?? "",
      pull: async () => {},
    });
    expect(await runtime.refreshImages(["img-a"])).toEqual([
      { image: "img-a", updated: false },
    ]);
  });

  test("a failed pull is reported, not thrown, and later images still refresh", async () => {
    const ids = new Map<string, string>();
    const { runtime } = refreshHarness(ids, new Set(["img-a"]));
    const results = await runtime.refreshImages(["img-a", "img-b"]);
    expect(results).toEqual([
      { image: "img-a", updated: false, error: "registry unreachable" },
      { image: "img-b", updated: true },
    ]);
  });

  test("duplicate references pull once", async () => {
    const ids = new Map<string, string>();
    const { runtime, pulls } = refreshHarness(ids);
    await runtime.refreshImages(["img-a", "img-a"]);
    expect(pulls).toEqual(["img-a"]);
  });
});

describe("DockerRuntime.snapshotTokenOf", () => {
  test("returns SNAPSHOT_TOKEN from the inspected container env", async () => {
    const runtime = runtimeWithApi({
      inspect: async () => containerInfo({ SNAPSHOT_TOKEN: "tok-123" }),
      list: async () => new Map(),
    });
    expect(await runtime.snapshotTokenOf("user1/prf_abc")).toBe("tok-123");
  });

  test("returns undefined when the container or token is absent", async () => {
    const missing = runtimeWithApi({
      inspect: async () => null,
      list: async () => new Map(),
    });
    expect(await missing.snapshotTokenOf("fp-prf_missing")).toBeUndefined();

    const empty = runtimeWithApi({
      inspect: async () => containerInfo({ SNAPSHOT_TOKEN: "" }),
      list: async () => new Map(),
    });
    expect(await empty.snapshotTokenOf("fp-prf_abc")).toBeUndefined();
  });

  test("resolves past a stopped fp- twin to the running labeled container", async () => {
    const twin: DockerContainerInfo = {
      ...containerInfo({ SNAPSHOT_TOKEN: "tok-dead" }),
      running: false,
    };
    const live: DockerContainerInfo = {
      ...containerInfo({ SNAPSHOT_TOKEN: "tok-live" }),
      running: true,
    };
    const runtime = runtimeWithApi({
      inspect: async (name: string) => {
        if (name === "fp-prf_abc") return twin;
        if (name === "user123-prf_abc") return live;
        return null;
      },
      list: async () => new Map([["user123-prf_abc", live]]),
    });
    expect(await runtime.snapshotTokenOf("fp-prf_abc")).toBe("tok-live");
  });
});
