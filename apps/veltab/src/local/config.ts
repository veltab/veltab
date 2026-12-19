/**
 * Server configuration from the environment (names unchanged from
 * the Go agent era, so deployment docs carry over).
 */

export interface ServerConfig {
  listenAddr: string;
  dataDir: string;
  /** Admin console password (scrypt-hashed at startup). */
  adminPassword: string;
  /** Bearer API key (empty disables the key path). */
  apiKey: string;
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
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const quality = (env.QUALITY_TIER ?? "clear").toLowerCase();
  return {
    listenAddr: env.LISTEN_ADDR ?? "0.0.0.0:8080",
    dataDir: env.DATA_DIR ?? "/data",
    adminPassword: env.ADMIN_PASSWORD ?? "",
    apiKey: env.API_KEY ?? "",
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
  };
}

function number_(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Startup validation (fail loud, like the Go agent did). */
export function validateConfig(config: ServerConfig): string | null {
  if (config.adminPassword && config.adminPassword.length < 12) {
    return "ADMIN_PASSWORD must be at least 12 characters";
  }
  if (!config.adminPassword && !config.apiKey) {
    return "set ADMIN_PASSWORD (console login) or API_KEY (API/MCP access)";
  }
  return null;
}
