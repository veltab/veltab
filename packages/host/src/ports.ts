/**
 * The container-capability abstraction: the only seam a browser
 * runtime implements. Docker (open-source edition), Cloudflare
 * Containers (cloud), and future runtimes (e.g. k8s) each provide
 * one `BrowserHost`; everything above this file — engines, session
 * policies, the profile service, the gateway — is runtime-blind.
 *
 * The seams are deliberate and few (deep modules, shallow
 * interfaces): `Runtime` is the lifecycle + transport, `ProfileData`
 * is the /data plane of one instance, `BlobStore` is where big
 * blobs (snapshots, backups) live, and `BrowserHost` ties a runtime
 * and its data access together. Everything else is domain code.
 */

import type { GuestSpec, InstanceResources, ServiceName } from "@veltab/contract";

/** Labels every instance a runtime manages for Veltab carries. */
export const INSTANCE_LABELS = {
  /** Profile id the instance serves. */
  profile: "veltab.profile",
  /** Constant "veltab"; lets orphan sweeps find our instances. */
  managedBy: "veltab.managed-by",
} as const;

/** One managed browser instance as the runtime reports it. */
export interface Instance {
  /** Stable runtime address (container name / DO-stub path). */
  ref: string;
  image: string;
  running: boolean;
  /** RFC 3339 start time of the current run, when running. */
  startedAt?: string | null;
  /** RFC 3339 finish time of the last run, when stopped and known. */
  finishedAt?: string | null;
  labels: Record<string, string>;
}

/** Creation input for one instance. */
export interface InstanceSpec {
  /** Stable per-profile name the runtime can address. */
  ref: string;
  image: string;
  /** OCI platform hint, e.g. "linux/amd64"; empty = runtime default. */
  platform?: string;
  /** Guest environment (see @veltab/contract guestEnv). */
  env: Record<string, string>;
  labels: Record<string, string>;
  resources?: InstanceResources | null;
  /** Runtime-scoped placement hint (Docker network name, region). */
  placement?: string | null;
}

export interface RuntimeCapabilities {
  /**
   * True when instance data survives a stop without a snapshot /
   * restore cycle (Docker volumes). False means the service must
   * snapshot before stop and restore after start (ephemeral disks).
   */
  dataPersistsWhenStopped: boolean;
  /** True when `Channel.socket()` (raw TCP) is available. */
  rawTcp: boolean;
}

/** A duplex byte stream to one service inside an instance. */
export interface SocketChannel {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

/**
 * The subset of the WebSocket surface the CDP client uses; each
 * runtime maps it onto its own transport (Node's global WebSocket
 * to the container address, workerd's fetch-upgrade socket).
 */
export interface WsLike {
  send(data: string | Uint8Array): void;
  close(): void;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/**
 * A connection to one service (port) inside a running instance.
 * HTTP/WebSocket traffic goes through `fetch` (the runtime proxies
 * the upgrade); raw byte streams through `socket`; browser-protocol
 * WebSocket sessions (CDP) through `webSocket`.
 */
export interface Channel {
  fetch(request: Request): Promise<Response>;
  socket(): Promise<SocketChannel>;
  /**
   * Open a WebSocket session to the service at the given path
   * (e.g. "/devtools/page/<id>"). Optional: only the automation
   * clients use it.
   */
  webSocket?(path: string): Promise<WsLike>;
}

/**
 * The instance lifecycle port. Implementations must make `start`
 * idempotent: ensure the image is present (pulling when needed),
 * create the instance when missing (or recreate it when the image
 * changed), and leave it running.
 */
export interface Runtime {
  readonly caps: RuntimeCapabilities;
  start(spec: InstanceSpec): Promise<Instance>;
  stop(ref: string): Promise<void>;
  /** Null when no such instance exists. */
  inspect(ref: string): Promise<Instance | null>;
  /**
   * Remove an instance. On persistent runtimes `withData` (default
   * true) also drops the stored profile data (volume/blob); pass
   * false to remove only the instance shell and keep the data — the
   * data-cycle cleanup and duplicate-reaping paths rely on that
   * distinction, since the data belongs to whichever instance of the
   * profile survives.
   */
  remove(ref: string, opts?: { withData?: boolean }): Promise<void>;
  list(selector?: { labels?: Record<string, string> }): Promise<Instance[]>;
  /** Connect to a named service inside a running instance. */
  connect(ref: string, service: ServiceName): Promise<Channel>;
  /**
   * The SNAPSHOT_TOKEN currently in the instance's env (Docker reads
   * the container env; other runtimes may omit this). Used to match
   * data-plane calls to the instance actually resolved by `ref`.
   */
  snapshotTokenOf?(ref: string): Promise<string | undefined>;
}

/** One stored extension of a profile. */
export interface ExtensionEntry {
  name: string;
  /** Disabled extensions stay on disk but are not loaded at launch. */
  enabled?: boolean;
}

/** Disk usage of a profile's /data. */
export interface DiskUsage {
  totalMb: number;
  cacheMb: number;
}

/** One download found in the instance's Downloads directory. */
export interface DownloadEntry {
  filename: string;
  sizeBytes: number;
}

/**
 * The /data plane of one instance: profile data in and out, and the
 * maintenance operations the console exposes. One generic
 * implementation (`sidecarProfileData`) serves every runtime via
 * the in-image sidecar; persistent runtimes may swap in a stopped
 * variant backed by their volume APIs.
 */
export interface ProfileData {
  /** tar.gz of /data (caches and locks excluded). */
  readAll(): Promise<Uint8Array>;
  /** Extract a tar.gz into /data; `hold` defers the launch release. */
  restore(data: Uint8Array, opts?: { hold?: boolean }): Promise<void>;
  /** No snapshot exists — release any restore hold immediately. */
  skipRestore(): Promise<void>;

  listExtensions(): Promise<ExtensionEntry[]>;
  installExtension(name: string, zip: Uint8Array): Promise<void>;
  removeExtension(name: string): Promise<void>;

  listDownloads(): Promise<DownloadEntry[]>;
  /** One download, base64 payload in JSON (size-capped by the sidecar). */
  download(filename: string): Promise<{ filename: string; contentBase64: string }>;
  upload(name: string, data: Uint8Array): Promise<void>;

  diskUsage(): Promise<DiskUsage>;
  cleanCache(): Promise<{ ok: boolean; freedBytes?: number }>;
  /** Tail of browser/sidecar logs. */
  logs(): Promise<string>;
}

/** A keyed binary store (R2 in the cloud, the data dir self-hosted). */
export interface BlobStore {
  put(
    key: string,
    data: Uint8Array,
    metadata?: Record<string, string>,
  ): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<
    { key: string; sizeBytes?: number; metadata?: Record<string, string> }[]
  >;
}

/**
 * A browser runtime + its data access: the whole thing the profile
 * service needs from the infrastructure. Editions construct one and
 * hand it to `BrowserService`; nothing above sees the runtime kind.
 */
export interface BrowserHost {
  readonly runtime: Runtime;
  /**
   * A ProfileData client for one instance (resolves once the
   * transport is connected). `snapshotToken` is the per-start
   * secret the sidecar requires; persistent runtimes may accept a
   * stopped instance here (volume APIs) and ignore the token.
   */
  data(
    ref: string,
    opts?: { snapshotToken?: string },
  ): Promise<ProfileData>;
  /** Where big blobs (snapshots, backups) live for this host. */
  blobs: BlobStore;
}
