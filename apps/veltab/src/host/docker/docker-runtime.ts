/**
 * DockerHost: the BrowserHost for the self-hosted edition (ADR-0030).
 *
 * One profile = one container (fp-<id>) + one named volume
 * (fp-data-<id>) on the internal profile network, no published
 * ports. Instance channels address the container IP directly (the
 * host is on the Docker bridge network); WebSocket sessions use
 * Node's global WebSocket against the same address; raw sockets
 * wrap node:net via stream.Duplex.toWeb. Data persists in the
 * volume across stops (dataPersistsWhenStopped: true).
 */

import { connect as netConnect } from "node:net";
import { Duplex } from "node:stream";
import { mkdirSync, openSync, readSync, writeSync, closeSync, statSync, readdirSync, rmSync, existsSync, unlinkSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import type { ServiceName } from "@veltab/contract";
import { PORTS } from "@veltab/contract";
import {
  connectSidecarData,
  type BlobStore,
  type BrowserHost,
  type Channel,
  type Instance,
  type InstanceSpec,
  type Runtime,
  type RuntimeCapabilities,
} from "@veltab/host";
import { DockerApi, containerIp, type DockerContainerInfo } from "./docker-api";

export interface DockerHostOptions {
  socketPath: string;
  network: string;
  dataDir: string;
  /** Container resource limits. */
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  platform?: string;
}

/** Outcome of one tag re-pull (see DockerRuntime.refreshImages). */
export interface ImageRefresh {
  image: string;
  /** True when the tag now resolves to a different image ID. */
  updated: boolean;
  /** Pull failure detail; absent on success. */
  error?: string;
}

const MANAGED_LABEL = "veltab.managed-by";
const PROFILE_LABEL = "veltab.profile";

export function instanceRefOf(profileId: string): string {
  return `fp-${profileId}`;
}

export function volumeNameOf(profileId: string): string {
  return `fp-data-${profileId}`;
}

/**
 * Decide which container name a connect() ref should address. A
 * running container under the ref itself is the self-hosted fast
 * path. Otherwise an "fp-<id>" ref resolves to a container carrying
 * the profile label, preferring a running one: a stopped fp-<id>
 * container (e.g. a leftover data-cycle shell) must never shadow
 * the profile's running instance under another name. When nothing
 * is running, a stopped fp-<id> container is the profile's own
 * instance and stays addressed, so callers get the clear
 * "not running" error; everything else stays unchanged.
 */
export function pickContainerName(
  ref: string,
  self: { running: boolean } | null,
  labeled: ReadonlyMap<string, { running: boolean }>,
): string {
  if (self?.running) return ref;
  if (!ref.startsWith("fp-")) return ref;
  let fallback: string | null = null;
  for (const [name, info] of labeled) {
    if (info.running) return name;
    if (fallback === null) fallback = name;
  }
  if (self) return ref;
  return fallback ?? ref;
}

export class DockerRuntime implements Runtime {
  readonly caps: RuntimeCapabilities = {
    dataPersistsWhenStopped: true,
    rawTcp: true,
  };
  private readonly api: DockerApi;
  private readonly options: DockerHostOptions;
  private readonly pullFlights = new Map<string, Promise<void>>();

  constructor(options: DockerHostOptions) {
    this.options = options;
    this.api = new DockerApi(options.socketPath);
  }

  /** The raw API surface (stopped-data access, admin sweeps). */
  get dockerApi(): DockerApi {
    return this.api;
  }

  async ensureNetwork(): Promise<void> {
    await this.api.ensureNetwork(this.options.network);
  }

  async start(spec: InstanceSpec): Promise<Instance> {
    await this.ensureImage(spec.image);
    let info = await this.api.inspect(spec.ref);
    if (info) {
      const imageId = await this.api.imageId(spec.image);
      const imageDrift = Boolean(imageId && info.image && info.image !== imageId);
      const existingToken = info.env["SNAPSHOT_TOKEN"] || undefined;
      const specToken = spec.env["SNAPSHOT_TOKEN"] || undefined;
      const tokenDrift = existingToken !== specToken;
      if (imageDrift || tokenDrift) {
        // Image or SNAPSHOT_TOKEN drift: recreate (the volume survives).
        await this.api.remove(spec.ref);
        info = null;
      }
    }
    if (!info) {
      await this.api.create({
        name: spec.ref,
        image: spec.image,
        platform: spec.platform ?? this.options.platform,
        env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
        labels: spec.labels,
        volume: volumeNameOf(spec.labels[PROFILE_LABEL] ?? spec.ref),
        network: spec.placement ?? this.options.network,
        memoryBytes: (spec.resources?.memoryMib ?? this.options.memoryMb) * 1024 * 1024,
        nanoCpus: Math.round((spec.resources?.vcpu ?? this.options.cpus) * 1e9),
        pidsLimit: this.options.pidsLimit,
      });
      info = await this.api.inspect(spec.ref);
    }
    if (!info?.running) {
      await this.api.start(spec.ref);
      info = (await this.api.inspect(spec.ref)) ?? info;
    }
    return {
      ref: spec.ref,
      image: spec.image,
      running: info?.running ?? true,
      startedAt: info?.startedAt || new Date().toISOString(),
      labels: spec.labels,
    };
  }

  /** Pull once per image reference; concurrent callers share the flight. */
  private async ensureImage(image: string): Promise<void> {
    if ((await this.api.imageId(image)) !== "") return;
    await this.pullImage(image);
  }

  /** Pull an image reference; concurrent callers share the flight. */
  private async pullImage(image: string): Promise<void> {
    let flight = this.pullFlights.get(image);
    if (!flight) {
      flight = this.api.pull(image, this.options.platform).finally(() => {
        this.pullFlights.delete(image);
      });
      this.pullFlights.set(image, flight);
    }
    await flight;
  }

  /**
   * Re-pull image tags and report which ones moved. Browser
   * images are mutable tags (`-latest`): the first start pulls
   * whatever the tag then points at and nothing re-checks it
   * afterwards, so a long-lived install stays on that digest
   * forever — including a broken one. The server calls this in
   * the background at startup; a moved tag is adopted by
   * start(), which recreates a profile's container when its
   * image ID no longer matches the tag's. Pulling never touches
   * running containers. Per-image failures land in the result,
   * never throw.
   */
  async refreshImages(images: readonly string[]): Promise<ImageRefresh[]> {
    const results: ImageRefresh[] = [];
    for (const image of new Set(images)) {
      try {
        const before = await this.api.imageId(image);
        await this.pullImage(image);
        const after = await this.api.imageId(image);
        results.push({ image, updated: after !== "" && after !== before });
      } catch (error) {
        results.push({
          image,
          updated: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }

  async stop(ref: string): Promise<void> {
    await this.api.stop(ref);
  }

  async inspect(ref: string): Promise<Instance | null> {
    const info = await this.api.inspect(ref);
    if (!info) return null;
    return {
      ref,
      image: info.image,
      running: info.running,
      startedAt: info.startedAt || null,
      finishedAt: info.finishedAt || null,
      labels: info.labels ?? {},
    };
  }

  /**
   * Remove the container; withData (default) also drops the profile
   * volume. A profile can be backed by more than the literal ref
   * container: cloud-driven instances carry the profile label under a
   * "<userId>-<profileId>" name, and a stopped one still pins the
   * data volume (docker answers 409), so every container carrying
   * the profile label is removed before the volume is dropped.
   */
  async remove(ref: string, opts?: { withData?: boolean }): Promise<void> {
    const names = new Set<string>([ref, await this.resolveRef(ref)]);
    if (ref.startsWith("fp-")) {
      const labeled = await this.api.list({ [PROFILE_LABEL]: ref.slice(3) });
      for (const name of labeled.keys()) names.add(name);
    }
    for (const name of names) await this.api.remove(name);
    if ((opts?.withData ?? true) && ref.startsWith("fp-")) {
      await this.api.removeVolume(volumeNameOf(ref.slice(3)));
    }
  }

  async list(selector?: { labels?: Record<string, string> }): Promise<Instance[]> {
    const containers = await this.api.list(selector?.labels ?? { [MANAGED_LABEL]: "veltab" });
    const out: Instance[] = [];
    for (const [ref, info] of containers) {
      if (selector?.labels) {
        const match = Object.entries(selector.labels).every(
          ([key, value]) => (info.labels ?? {})[key] === value,
        );
        if (!match) continue;
      }
      out.push({
        ref,
        image: info.image,
        running: info.running,
        startedAt: info.startedAt || null,
        finishedAt: info.finishedAt || null,
        labels: info.labels ?? {},
      });
    }
    return out;
  }

  /** Recover the instance's SNAPSHOT_TOKEN from its container env. */
  async snapshotTokenOf(ref: string): Promise<string | undefined> {
    const resolved = await this.resolveRef(ref);
    const info = await this.api.inspect(resolved);
    const token = info?.env["SNAPSHOT_TOKEN"];
    return token ? token : undefined;
  }

  /** The container IP on the profile network, "" when unreachable. */
  async addressOf(ref: string): Promise<string> {
    const info = await this.api.inspect(ref);
    if (!info?.running) throw new Error(`instance ${ref} is not running`);
    return containerIp(info, this.options.network);
  }

  /**
   * Resolve a profile-addressed ref to the container actually
   * backing it. Self-hosted refs inspect directly; cloud containers
   * are addressed by "<userId>/<profileId>" but consumers still ask
   * by "fp-<profileId>", so fall back to the profile label — and a
   * stopped fp-<profileId> container never wins over a running
   * labeled one.
   */
  private async resolveRef(ref: string): Promise<string> {
    const info = await this.api.inspect(ref);
    if (info?.running || !ref.startsWith("fp-")) {
      return pickContainerName(ref, info, new Map());
    }
    const labeled = await this.api.list({ [PROFILE_LABEL]: ref.slice(3) });
    return pickContainerName(ref, info, labeled);
  }

  async connect(ref: string, service: ServiceName): Promise<Channel> {
    const resolved = await this.resolveRef(ref);
    const ip = await this.addressOf(resolved);
    const port = PORTS[service];
    return {
      fetch: (request: Request) =>
        fetch(`http://${ip}:${port}${new URL(request.url).pathname}${new URL(request.url).search}`, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          duplex: "half",
        } as RequestInit),
      socket: async () => {
        const socket = netConnect(port, ip);
        await new Promise<void>((resolvePromise, rejectPromise) => {
          socket.once("connect", resolvePromise);
          socket.once("error", rejectPromise);
        });
        return Duplex.toWeb(socket) as import("@veltab/host").SocketChannel;
      },
      webSocket: async (path: string) => {
        const WebSocketImpl = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
        if (!WebSocketImpl) throw new Error("no global WebSocket available");
        const ws = new WebSocketImpl(`ws://${ip}:${port}${path}`);
        await new Promise<void>((resolvePromise, rejectPromise) => {
          ws.addEventListener("open", () => resolvePromise(), { once: true });
          ws.addEventListener("error", () => rejectPromise(new Error("cdp websocket failed")), {
            once: true,
          });
        });
        return ws as unknown as import("@veltab/host").WsLike;
      },
    };
  }
}

// ----------------------------------------------------------------
// Filesystem blob store (snapshots/backups live under DATA_DIR).

export class FsBlobStore implements BlobStore {
  constructor(private readonly root: string) {}

  private fullPath(key: string): string | null {
    const full = resolvePath(this.root, key);
    if (full !== resolvePath(this.root) && !full.startsWith(resolvePath(this.root) + "/")) {
      return null;
    }
    return full;
  }

  async put(key: string, data: Uint8Array, metadata?: Record<string, string>): Promise<void> {
    const full = this.fullPath(key);
    if (!full) throw new Error(`invalid blob key ${key}`);
    mkdirSync(full.slice(0, full.lastIndexOf("/")), { recursive: true });
    const fd = openSync(full, "w");
    try {
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
    if (metadata) {
      writeFileSync(`${full}.meta.json`, JSON.stringify(metadata));
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    const full = this.fullPath(key);
    if (!full || !existsSync(full)) return null;
    const size = statSync(full).size;
    const buffer = Buffer.alloc(size);
    const fd = openSync(full, "r");
    try {
      let offset = 0;
      while (offset < size) {
        offset += readSync(fd, buffer, offset, size - offset, offset);
      }
    } finally {
      closeSync(fd);
    }
    return new Uint8Array(buffer);
  }

  async delete(key: string): Promise<void> {
    const full = this.fullPath(key);
    if (!full) return;
    try {
      unlinkSync(full);
    } catch {
      // Absent.
    }
    try {
      unlinkSync(`${full}.meta.json`);
    } catch {
      // No metadata sidecar.
    }
  }

  async list(prefix: string): Promise<{ key: string; sizeBytes?: number; metadata?: Record<string, string> }[]> {
    const dir = this.fullPath(prefix);
    if (!dir || !existsSync(dir)) return [];
    const out: { key: string; sizeBytes?: number; metadata?: Record<string, string> }[] = [];
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (!item.isFile() || item.name.endsWith(".meta.json")) continue;
      const key = `${prefix}${item.name}`;
      const metaPath = this.fullPath(`${prefix}${item.name}.meta.json`);
      let metadata: Record<string, string> | undefined;
      if (metaPath && existsSync(metaPath)) {
        try {
          metadata = JSON.parse(readFileSyncText(metaPath)) as Record<string, string>;
        } catch {
          metadata = undefined;
        }
      }
      out.push({ key, sizeBytes: statSync(join(dir, item.name)).size, metadata });
    }
    return out;
  }

  /** Recursive removal under a prefix (volume teardown). */
  async deletePrefix(prefix: string): Promise<void> {
    const dir = this.fullPath(prefix);
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
}

function readFileSyncText(path: string): string {
  const size = statSync(path).size;
  const buffer = Buffer.alloc(size);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, size, 0);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}

function writeFileSync(path: string, data: string): void {
  const fd = openSync(path, "w");
  try {
    writeSync(fd, Buffer.from(data, "utf8"));
  } finally {
    closeSync(fd);
  }
}

/** The self-hosted BrowserHost: Docker runtime + fs blobs + sidecar data. */
export function createDockerHost(options: DockerHostOptions): BrowserHost & {
  runtime: DockerRuntime;
  blobs: FsBlobStore;
} {
  const runtime = new DockerRuntime(options);
  const blobs = new FsBlobStore(join(options.dataDir, "blobs"));
  return {
    runtime,
    blobs,
    data: (ref, opts) => connectSidecarData(runtime, ref, opts),
  };
}
