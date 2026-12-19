#!/usr/bin/env bun
/**
 * Local development: the server (bun, real Docker) + the console
 * dev server (vite, proxying /v1 and the stream paths).
 */
import { spawn, type Subprocess } from "bun";

const children: Subprocess[] = [];

function run(name: string, cmd: string[], env?: Record<string, string>) {
  console.log(`> ${name}`);
  const child = spawn({
    cmd,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}

run("server", ["bun", "apps/veltab/src/main.ts"], {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? "dev-password-123456",
  DATA_DIR: process.env.DATA_DIR ?? ".dev-data",
  VELTAB_WEB_DIST: "",
  LISTEN_ADDR: "127.0.0.1:8080",
});

run("console", ["bunx", "--bun", "vite"], {
  // vite.config.ts proxies to the server above.
});

process.on("SIGINT", () => {
  for (const child of children) child.kill();
  process.exit(0);
});

await Promise.all(children.map((child) => child.exited));
