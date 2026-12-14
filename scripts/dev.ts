/**
 * Local dev loop. `bun run dev` starts the Go agent (:8080) and the
 * Vite UI (:5173, proxies /api to the agent); `dev:api` / `dev:web`
 * start just one. State lives in ./.dev-data.
 *
 * Override with DEV_DATA and DEV_PASSWORD.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const target = process.argv[2];
if (target && target !== "api" && target !== "web") {
  console.error("usage: bun scripts/dev.ts [api|web]");
  process.exit(2);
}

const dataDir = resolve(process.env.DEV_DATA ?? ".dev-data");
mkdirSync(dataDir, { recursive: true });
const password = process.env.DEV_PASSWORD ?? "dev-password-123456";

const jobs: { name: string; cmd: string[]; cwd?: string; env?: object }[] = [];
if (target !== "web") {
  jobs.push({
    name: "api",
    cmd: ["go", "run", "./cmd/veltab"],
    env: { ADMIN_PASSWORD: password, DATA_DIR: dataDir },
  });
}
if (target !== "api") {
  jobs.push({ name: "web", cmd: ["bun", "run", "dev"], cwd: "apps/web" });
}

const procs = jobs.map((job) =>
  Bun.spawn(job.cmd, {
    cwd: job.cwd,
    env: { ...process.env, ...job.env },
    stdio: ["inherit", "inherit", "inherit"],
  }),
);

if (!target || target === "web") {
  console.log(`\nUI: http://localhost:5173  (admin / ${password})\n`);
}

const stopAll = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);

// First process to exit takes the rest down with it.
const first = await Promise.race(procs.map((p) => p.exited));
stopAll();
process.exit(first);
