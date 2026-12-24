/**
 * Server configuration from the environment (names unchanged from
 * the Go agent era, so deployment docs carry over).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

export interface ServerConfig {
  listenAddr: string;
  dataDir: string;
  /**
   * Admin console password (scrypt-hashed at startup).
   * Authoritative on every boot: when it no longer matches the
   * stored admin credential, the stored credential is replaced
   * (see LocalAuth), so editing it in .env rotates the password.
   */
  adminPassword: string;
  /** Bearer API key (empty disables the key path). */
  apiKey: string;
  /**
   * Secure store master key (base64 of 32 bytes). Empty means
   * "use DATA_DIR/vault.key, generated on first start".
   */
  vaultMasterKey: string;
  /** Browser images per public engine (ADR-0031). */
  images: { chromium: string; firefox: string };
  browserPlatform: string;
  qualityTier: "smooth" | "clear";
  dockerSocket: string;
  dockerNetwork: string;
  geoDetectUrl: string;
  idleStopMinutes: number;
  backupIntervalHours: number;
  backupPassword: string;
  backupKeep: number;
  allowPrivateProxy: boolean;
  containerMemoryMb: number;
  containerCpus: number;
  containerPidsLimit: number;
  /** NodeLink cloud mode settings. */
  cloud: {
    registrationToken: string;
    nodeName: string;
    apiBase: string;
    capacityProfiles: number;
  };
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const quality = (env.QUALITY_TIER ?? "clear").toLowerCase();
  return {
    listenAddr: env.LISTEN_ADDR ?? "0.0.0.0:8080",
    dataDir: env.DATA_DIR ?? "/data",
    adminPassword: env.ADMIN_PASSWORD ?? "",
    apiKey: env.API_KEY ?? "",
    vaultMasterKey: env.VAULT_MASTER_KEY ?? "",
    images: {
      chromium:
        env.BROWSER_IMAGE_CHROMIUM ??
        env.BROWSER_IMAGE ??
        "ghcr.io/veltab/veltab-browser:chromium-latest",
      firefox:
        env.BROWSER_IMAGE_FIREFOX ??
        "ghcr.io/veltab/veltab-browser:firefox-latest",
    },
    browserPlatform: env.BROWSER_PLATFORM ?? "",
    qualityTier: quality === "smooth" ? "smooth" : "clear",
    dockerSocket: env.DOCKER_SOCKET ?? "/var/run/docker.sock",
    dockerNetwork: env.DOCKER_NETWORK ?? "fp-net",
    geoDetectUrl: env.GEO_DETECT_URL ?? "https://ip.hydrz.cn/",
    idleStopMinutes: number_(env.IDLE_STOP_MINUTES, 30),
    backupIntervalHours: number_(env.BACKUP_INTERVAL_HOURS, 0),
    backupPassword: env.BACKUP_PASSWORD ?? "",
    backupKeep: number_(env.BACKUP_KEEP, 10),
    allowPrivateProxy: env.ALLOW_PRIVATE_PROXY === "1" || env.ALLOW_PRIVATE_PROXY === "true",
    containerMemoryMb: number_(env.CONTAINER_MEMORY_MB, 2048),
    containerCpus: number_(env.CONTAINER_CPUS, 1.5),
    containerPidsLimit: number_(env.CONTAINER_PIDS_LIMIT, 512),
    cloud: {
      registrationToken: env.CLOUD_REGISTRATION_TOKEN ?? "",
      nodeName: env.CLOUD_NODE_NAME ?? "",
      apiBase: (env.CLOUD_API_BASE ?? "https://veltab.app").replace(/\/+$/, ""),
      capacityProfiles: number_(env.CLOUD_CAPACITY_PROFILES, 8),
    },
  };
}

function number_(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** True when this server is configured as a NodeLink cloud node. */
export function isCloudMode(config: ServerConfig, dataDir: string): boolean {
  return (
    config.cloud.registrationToken !== "" || existsSync(join(dataDir, "cloud-node.json"))
  );
}

/** Startup validation (fail loud, like the Go agent did). */
export function validateConfig(config: ServerConfig): string | null {
  if (config.adminPassword && config.adminPassword.length < 12) {
    return "ADMIN_PASSWORD must be at least 12 characters";
  }
  if (!isCloudMode(config, config.dataDir) && !config.adminPassword && !config.apiKey) {
    return "set ADMIN_PASSWORD (console login) or API_KEY (API/MCP access)";
  }
  return null;
}
