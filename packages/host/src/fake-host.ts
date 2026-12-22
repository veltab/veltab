/**
 * FakeHost: an in-memory BrowserHost for domain tests and local
 * development without a container runtime. Deterministic, no I/O:
 * instances live in a map, /data in byte buffers, blobs in a map.
 * The host contract test suite (host-contract-tests.ts) runs
 * against FakeHost in every CI run and against real runtimes in
 * integration.
 */

import type { ServiceName } from "@veltab/contract";
import { writeTar } from "./tarball";
import type {
  BlobStore,
  BrowserHost,
  Channel,
  DiskUsage,
  ExtensionEntry,
  Instance,
  InstanceSpec,
  ProfileData,
  Runtime,
  RuntimeCapabilities,
} from "./ports";

/** Internal /data state of one fake instance. */
interface FakeData {
  tarGz: Uint8Array | null;
  extensions: Map<string, Uint8Array>;
  downloads: Map<string, Uint8Array>;
  uploads: Map<string, Uint8Array>;
  logs: string[];
  holdReleased: boolean;
}

export class FakeRuntime implements Runtime {
  readonly caps: RuntimeCapabilities;
  readonly instances = new Map<string, { spec: InstanceSpec; state: Instance }>();
  /** Set by tests to fail the next N start() calls. */
  startFailures = 0;

  constructor(caps: Partial<RuntimeCapabilities> = {}) {
    this.caps = {
      dataPersistsWhenStopped: true,
      rawTcp: false,
      ...caps,
    };
  }

  async start(spec: InstanceSpec): Promise<Instance> {
    if (this.startFailures > 0) {
      this.startFailures -= 1;
      throw new Error(`fake start failure for ${spec.ref}`);
    }
    const existing = this.instances.get(spec.ref);
    if (existing) {
      // Image drift => recreate.
      if (existing.spec.image !== spec.image) {
        existing.spec = spec;
        existing.state = {
          ...existing.state,
          image: spec.image,
          running: true,
          startedAt: new Date().toISOString(),
          finishedAt: null,
        };
      } else {
        existing.spec = spec;
        existing.state.running = true;
        existing.state.startedAt ||= new Date().toISOString();
        existing.state.finishedAt = null;
      }
      return existing.state;
    }
    const state: Instance = {
      ref: spec.ref,
      image: spec.image,
      running: true,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      labels: { ...spec.labels },
    };
    this.instances.set(spec.ref, { spec, state });
    return state;
  }

  async stop(ref: string): Promise<void> {
    const entry = this.instances.get(ref);
    if (entry) {
      entry.state.running = false;
      entry.state.startedAt = null;
      entry.state.finishedAt = new Date().toISOString();
    }
  }

  async inspect(ref: string): Promise<Instance | null> {
    return this.instances.get(ref)?.state ?? null;
  }

  async remove(ref: string, opts?: { withData?: boolean }): Promise<void> {
    void opts; // The fake keeps /data in its own map either way.
    this.instances.delete(ref);
  }

  async list(
    selector?: { labels?: Record<string, string> },
  ): Promise<Instance[]> {
    const out: Instance[] = [];
    for (const { state } of this.instances.values()) {
      if (selector?.labels) {
        const match = Object.entries(selector.labels).every(
          ([key, value]) => state.labels[key] === value,
        );
        if (!match) continue;
      }
      out.push(state);
    }
    return out;
  }

  /** Tests register per-ref service handlers; fetches hit them. */
  readonly services = new Map<string, (request: Request) => Promise<Response>>();

  async connect(ref: string, service: ServiceName): Promise<Channel> {
    const entry = this.instances.get(ref);
    if (!entry) throw new Error(`fake instance ${ref} does not exist`);
    if (!entry.state.running) {
      throw new Error(`fake instance ${ref} is not running`);
    }
    const handler = this.services.get(`${ref}:${service}`);
    return {
      async fetch(request: Request) {
        const target = handler ?? defaultEngineHandler;
        return target(request);
      },
      async socket() {
        throw new Error("fake runtime has no raw TCP");
      },
    };
  }
}

/** An in-memory BlobStore. */
export class FakeBlobStore implements BlobStore {
  readonly blobs = new Map<
    string,
    { data: Uint8Array; metadata?: Record<string, string> }
  >();

  async put(
    key: string,
    data: Uint8Array,
    metadata?: Record<string, string>,
  ): Promise<void> {
    this.blobs.set(key, { data, metadata });
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.blobs.get(key)?.data ?? null;
  }
  async delete(key: string): Promise<void> {
    this.blobs.delete(key);
  }
  async list(prefix: string) {
    return [...this.blobs.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, blob]) => ({
        key,
        sizeBytes: blob.data.byteLength,
        metadata: blob.metadata,
      }));
  }
}

const MB = 1024 * 1024;
/** An empty-but-valid tar, mirroring the sidecar's empty /data. */
const EMPTY_TAR = writeTar([]);

/**
 * Default engine answers for services without a registered
 * handler: the readiness probes the domain runs (CDP
 * /json/version, bridge /health) both succeed.
 */
const defaultEngineHandler = async (request: Request): Promise<Response> => {
  const path = new URL(request.url).pathname;
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json" },
    });
  if (path === "/json/version") return json({ Browser: "Fake/999" });
  if (path === "/health") return json({ browserVersion: "Fake/999" });
  return new Response("ok");
};

/** Base64 without Node globals (web-standard btoa, chunked). */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * The full in-memory BrowserHost. `data()` serves the sidecar
 * protocol over the fake runtime's channel — the same wire the
 * real sidecar speaks — so the sidecar client itself is under test.
 */
export function createFakeHost(
  caps: Partial<RuntimeCapabilities> = {},
): BrowserHost & { runtime: FakeRuntime; blobs: FakeBlobStore; data_: Map<string, FakeData> } {
  const runtime = new FakeRuntime(caps);
  const blobs = new FakeBlobStore();
  const data_ = new Map<string, FakeData>();

  const dataFor = (ref: string): FakeData => {
    let d = data_.get(ref);
    if (!d) {
      d = {
        tarGz: null,
        extensions: new Map(),
        downloads: new Map(),
        uploads: new Map(),
        logs: [],
        holdReleased: false,
      };
      data_.set(ref, d);
    }
    return d;
  };

  const json = (value: unknown): Response =>
    new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json" },
    });

  // The fake serves one handler per ref; wire it lazily on start.
  const originalStart = runtime.start.bind(runtime);
  runtime.start = async (spec: InstanceSpec) => {
    const result = await originalStart(spec);
    runtime.services.set(`${spec.ref}:sidecar`, (request: Request) =>
      handleSidecar(request, dataFor(spec.ref)),
    );
    return result;
  };

  async function handleSidecar(
    request: Request,
    data: FakeData,
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const name = url.searchParams.get("name") ?? "";
    switch (`${request.method} ${path}`) {
      case "GET /health":
        return new Response("ok");
      case "GET /snapshot": {
        const archive = data.tarGz ?? EMPTY_TAR;
        return new Response(archive as unknown as BodyInit, {
          headers: { "content-type": "application/x-tar" },
        });
      }
      case "POST /restore": {
        data.tarGz = new Uint8Array(await request.arrayBuffer());
        data.holdReleased = url.searchParams.get("hold") !== "1";
        return new Response("ok");
      }
      case "POST /skip":
        data.holdReleased = true;
        return new Response("ok");
      case "GET /extensions":
        return json({
          extensions: [...data.extensions.keys()].map((extension) => ({
            name: extension,
            enabled: true,
          })) satisfies ExtensionEntry[],
        });
      case "POST /extension": {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
          return new Response("invalid extension name", { status: 400 });
        }
        data.extensions.set(name, new Uint8Array(await request.arrayBuffer()));
        return new Response("ok");
      }
      case "DELETE /extension": {
        if (!data.extensions.has(name)) {
          return new Response("not found", { status: 404 });
        }
        data.extensions.delete(name);
        return json({ ok: true });
      }
      case "GET /downloads":
        return json({
          downloads: [...data.downloads.entries()].map(([filename, bytes]) => ({
            filename,
            sizeBytes: bytes.byteLength,
          })),
        });
      case "GET /download": {
        const bytes = data.downloads.get(name);
        if (!bytes) return new Response("not found", { status: 404 });
        return json({
          filename: name,
          contentBase64: toBase64(bytes),
        });
      }
      case "POST /upload": {
        data.uploads.set(name, new Uint8Array(await request.arrayBuffer()));
        return new Response("ok");
      }
      case "GET /disk":
        return json({
          totalMb: 5120,
          cacheMb: 120,
        } satisfies DiskUsage);
      case "POST /clean-cache":
        return json({ ok: true, freedBytes: 42 * MB });
      case "GET /logs":
        return new Response(data.logs.join("\n"));
      default:
        return new Response("not found", { status: 404 });
    }
  }

  const host: BrowserHost = {
    runtime,
    blobs,
    data: (ref) => {
      const entry = runtime.instances.get(ref);
      if (!entry) throw new Error(`fake instance ${ref} does not exist`);
      const data = dataFor(ref);
      return Promise.resolve({
        async readAll() {
          return data.tarGz ?? EMPTY_TAR;
        },
        async restore(bytes, opts) {
          data.tarGz = bytes;
          data.holdReleased = opts?.hold !== true;
        },
        async skipRestore() {
          data.holdReleased = true;
        },
        async listExtensions() {
          return [...data.extensions.keys()].map((extension) => ({
            name: extension,
            enabled: true,
          }));
        },
        async installExtension(name, zip) {
          data.extensions.set(name, zip);
        },
        async removeExtension(name) {
          if (!data.extensions.delete(name)) {
            throw new Error(`extension ${name} not installed`);
          }
        },
        async listDownloads() {
          return [...data.downloads.entries()].map(([filename, bytes]) => ({
            filename,
            sizeBytes: bytes.byteLength,
          }));
        },
        async download(filename) {
          const bytes = data.downloads.get(filename);
          if (!bytes) throw new Error(`download ${filename} not found`);
          return {
            filename,
            contentBase64: toBase64(bytes),
          };
        },
        async upload(name, bytes) {
          data.uploads.set(name, bytes);
        },
        async diskUsage() {
          return { totalMb: 5120, cacheMb: 120 };
        },
        async cleanCache() {
          return { ok: true, freedBytes: 42 * MB };
        },
        async logs() {
          return data.logs.join("\n");
        },
      } satisfies ProfileData);
    },
  };

  return Object.assign(host, { runtime, blobs, data_ });
}

export type { FakeData };
