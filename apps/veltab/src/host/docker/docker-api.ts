/**
 * Minimal Docker Engine API client over the unix socket (port of
 * the Go agent's internal/dockerapi). Only the operations the
 * DockerHost needs: instance lifecycle, image pull with
 * single-flight dedup (in the runtime), volumes, and the archive
 * in/out used for stopped-instance data access. Exec and logs are
 * NOT implemented — the in-image sidecar owns the data plane.
 */

import { request as httpRequest } from "node:http";
import type { RequestOptions } from "node:http";

const API_VERSION = "v1.44";

export interface DockerApiOptions {
  socketPath: string;
}

interface RawResponse {
  status: number;
  body: Buffer;
}

/**
 * Docker container names must match [a-zA-Z0-9][a-zA-Z0-9_.-]*, but
 * BrowserHost refs are opaque and the cloud addresses instances as
 * "<userId>/<profileId>" (WP6: the slash made every node-side
 * docker create fail with 400 Invalid container name, and broke the
 * API URL paths the same way). Map a ref to its container name at
 * this boundary: invalid runs collapse to "-", a leading non-
 * alphanumeric is stripped. Ids in our alphabet carry no "-" or
 * "/", so the mapping is injective for real refs, and it is the
 * identity for the self-hosted edition's plain profile refs.
 */
export function dockerContainerName(name: string): string {
  const mapped = name.replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/^[^a-zA-Z0-9]+/, "");
  return mapped === "" ? "veltab-instance" : mapped;
}

export class DockerApi {
  constructor(private readonly socketPath: string) {}

  private request(
    method: string,
    path: string,
    body?: unknown,
    options?: { timeoutMs?: number },
  ): Promise<RawResponse> {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    return new Promise((resolvePromise, rejectPromise) => {
      const req = httpRequest(
        {
          ...({ socketPath: this.socketPath } as RequestOptions),
          method,
          path: `/${API_VERSION}${path}`,
          headers: payload
            ? { "content-type": "application/json", "content-length": payload.length }
            : undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }),
          );
        },
      );
      req.on("error", rejectPromise);
      if (options?.timeoutMs) req.setTimeout(options.timeoutMs, () => req.destroy(new Error("docker timeout")));
      if (payload) req.write(payload);
      req.end();
    });
  }

  /** Raw request returning the undecoded body (streams too). */
  async raw(
    method: string,
    path: string,
    body?: Buffer,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: Buffer }> {
    return new Promise((resolvePromise, rejectPromise) => {
      const req = httpRequest(
        {
          ...({ socketPath: this.socketPath } as RequestOptions),
          method,
          path: `/${API_VERSION}${path}`,
          headers: {
            ...(body ? { "content-length": body.length } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }),
          );
        },
      );
      req.on("error", rejectPromise);
      if (body) req.write(body);
      req.end();
    });
  }

  /** Container inspect subset, or null when it does not exist. */
  async inspect(name: string): Promise<DockerContainerInfo | null> {
    const { status, body } = await this.request("GET", `/containers/${dockerContainerName(name)}/json`);
    if (status === 404) return null;
    if (status !== 200) throw new Error(`docker inspect ${name}: status ${status}`);
    const parsed = JSON.parse(body.toString("utf8")) as {
      Image?: string;
      State?: {
        Running?: boolean;
        StartedAt?: string;
        FinishedAt?: string;
        Health?: { Status?: string };
      };
      NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> };
      Config?: { Env?: string[] };
    };
    const env: Record<string, string> = {};
    for (const entry of parsed.Config?.Env ?? []) {
      const eq = entry.indexOf("=");
      if (eq <= 0) continue;
      env[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
    return {
      image: parsed.Image ?? "",
      running: parsed.State?.Running ?? false,
      startedAt: parsed.State?.StartedAt ?? "",
      finishedAt: dockerTime(parsed.State?.FinishedAt),
      networkIps: parsed.NetworkSettings?.Networks ?? {},
      env,
    };
  }

  /** Containers matching a label filter, keyed by name. */
  async list(labels: Record<string, string>): Promise<Map<string, DockerContainerInfo>> {
    const filters = JSON.stringify({
      label: Object.entries(labels).map(([key, value]) => (value ? `${key}=${value}` : key)),
    });
    const { status, body } = await this.request(
      "GET",
      `/containers/json?all=true&filters=${encodeURIComponent(filters)}`,
    );
    if (status !== 200) throw new Error(`docker list: status ${status}`);
    const listed = JSON.parse(body.toString("utf8")) as {
      Names?: string[];
      ImageID?: string;
      State?: string;
      Labels?: Record<string, string>;
      NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> };
    }[];
    const out = new Map<string, DockerContainerInfo>();
    for (const item of listed) {
      const info: DockerContainerInfo = {
        image: item.ImageID ?? "",
        running: item.State === "running",
        startedAt: "",
        finishedAt: "",
        networkIps: item.NetworkSettings?.Networks ?? {},
        labels: item.Labels ?? {},
        env: {},
      };
      for (const name of item.Names ?? []) {
        out.set(name.replace(/^\//, ""), info);
      }
    }
    return out;
  }

  /** Current image ID for a reference, or "" when absent. */
  async imageId(image: string): Promise<string> {
    const { status, body } = await this.request(
      "GET",
      `/images/${encodeURIComponent(image)}/json`,
    );
    if (status !== 200) return "";
    try {
      return (JSON.parse(body.toString("utf8")) as { Id?: string }).Id ?? "";
    } catch {
      return "";
    }
  }

  /**
   * Pull an image. Unlike the other calls it has no client
   * timeout: a first browser-image pull can take minutes; the
   * progress stream reports failures as JSON error objects on an
   * otherwise-200 response.
   */
  async pull(image: string, platform?: string): Promise<void> {
    const [fromImage, tag] = splitImageTag(image);
    const query = new URLSearchParams({ fromImage });
    if (tag) query.set("tag", tag);
    if (platform) query.set("platform", platform);
    const { status, body } = await this.request(
      "POST",
      `/images/create?${query.toString()}`,
      undefined,
      { timeoutMs: 15 * 60_000 },
    );
    if (status !== 200) {
      throw new Error(`docker pull ${image}: status ${status}: ${body.toString("utf8").slice(0, 200)}`);
    }
    for (const line of body.toString("utf8").split("\n")) {
      try {
        const event = JSON.parse(line) as { error?: string };
        if (event.error) throw new Error(`docker pull ${image}: ${event.error}`);
      } catch (error) {
        if (error instanceof SyntaxError) continue; // non-JSON line
        throw error;
      }
    }
  }

  async create(spec: DockerCreateSpec): Promise<void> {
    const hostConfig: Record<string, unknown> = {
      Binds: [`${spec.volume}:/data`],
      NetworkMode: spec.network,
      ShmSize: 1024 * 1024 * 1024,
      Init: true,
      RestartPolicy: { Name: "unless-stopped" },
      CapDrop: ["ALL"],
      CapAdd: ["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE"],
      SecurityOpt: ["no-new-privileges:true"],
      LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
    };
    if (spec.memoryBytes > 0) hostConfig.Memory = spec.memoryBytes;
    if (spec.nanoCpus > 0) hostConfig.NanoCpus = spec.nanoCpus;
    if (spec.pidsLimit > 0) hostConfig.PidsLimit = spec.pidsLimit;
    const query = new URLSearchParams({
      name: dockerContainerName(spec.name),
      ...(spec.platform ? { platform: spec.platform } : {}),
    });
    const { status, body } = await this.request("POST", `/containers/create?${query.toString()}`, {
      Image: spec.image,
      Env: spec.env,
      Labels: spec.labels,
      HostConfig: hostConfig,
    });
    if (status !== 201) {
      throw new Error(`docker create ${spec.name}: status ${status}: ${body.toString("utf8").slice(0, 200)}`);
    }
  }

  async start(name: string): Promise<void> {
    const { status } = await this.request("POST", `/containers/${dockerContainerName(name)}/start`);
    if (status !== 204 && status !== 304) {
      throw new Error(`docker start ${name}: status ${status}`);
    }
  }

  async stop(name: string): Promise<void> {
    const { status } = await this.request("POST", `/containers/${dockerContainerName(name)}/stop?t=10`);
    if (status !== 204 && status !== 304 && status !== 404) {
      throw new Error(`docker stop ${name}: status ${status}`);
    }
  }

  async remove(name: string): Promise<void> {
    const { status } = await this.request("DELETE", `/containers/${dockerContainerName(name)}?force=true`);
    if (status !== 204 && status !== 404) {
      throw new Error(`docker remove ${name}: status ${status}`);
    }
  }

  async removeVolume(name: string): Promise<void> {
    const { status } = await this.request("DELETE", `/volumes/${name}?force=true`);
    if (status !== 204 && status !== 404) {
      throw new Error(`docker remove volume ${name}: status ${status}`);
    }
  }

  /** Tar of a path inside a (possibly stopped) container. */
  async archiveGet(name: string, path: string): Promise<Buffer> {
    const { status, body } = await this.raw(
      "GET",
      `/containers/${dockerContainerName(name)}/archive?path=${encodeURIComponent(path)}`,
    );
    if (status !== 200) throw new Error(`docker archive get ${name} ${path}: status ${status}`);
    return stripTarPax(body);
  }

  /** Extract a tar into a (possibly stopped) container at path. */
  async archivePut(name: string, path: string, tar: Buffer): Promise<void> {
    const { status, body } = await this.raw(
      "PUT",
      `/containers/${dockerContainerName(name)}/archive?path=${encodeURIComponent(path)}`,
      tar,
      { "content-type": "application/x-tar" },
    );
    if (status !== 200) {
      throw new Error(`docker archive put ${name}: status ${status}: ${body.toString("utf8").slice(0, 200)}`);
    }
  }

  async ensureNetwork(name: string): Promise<void> {
    await this.request("POST", "/networks/create", { Name: name, Driver: "bridge" });
  }
}

export interface DockerContainerInfo {
  image: string;
  running: boolean;
  startedAt: string;
  /** Finish time of the last run; "" when running or unknown (the list endpoint does not report it). */
  finishedAt: string;
  networkIps: Record<string, { IPAddress?: string }>;
  labels?: Record<string, string>;
  env: Record<string, string>;
}

/** Docker reports the zero time for containers that never finished. */
function dockerTime(value: string | undefined): string {
  if (!value || value.startsWith("0001-")) return "";
  return value;
}

export interface DockerCreateSpec {
  name: string;
  image: string;
  platform?: string;
  env: string[];
  labels: Record<string, string>;
  volume: string;
  network: string;
  memoryBytes: number;
  nanoCpus: number;
  pidsLimit: number;
}

/** IP of the container on the given network (first reachable fallback). */
export function containerIp(info: DockerContainerInfo, network: string): string {
  const onNetwork = info.networkIps[network]?.IPAddress;
  if (onNetwork) return onNetwork;
  for (const candidate of Object.values(info.networkIps)) {
    if (candidate?.IPAddress) return candidate.IPAddress;
  }
  return "";
}

function splitImageTag(image: string): [string, string] {
  if (image.includes("@")) return [image, ""];
  const colon = image.lastIndexOf(":");
  const slash = image.lastIndexOf("/");
  if (colon > slash) return [image.slice(0, colon), image.slice(colon + 1)];
  return [image, ""];
}

/**
 * Docker wraps GET archive responses in one tar stream whose first
 * entry holds the requested path's bytes. Extract the file content
 * from that single-entry tar (regular files only).
 */
function stripTarPax(tar: Buffer): Buffer {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(header.toString("utf8", 124, 136).replace(/\0.*$/, "").trim() || "0", 8);
    const type = String.fromCharCode(header[156] || 0x30);
    offset += 512;
    if (type === "0" || type === "\0") {
      return tar.subarray(offset, offset + size);
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return tar;
}
