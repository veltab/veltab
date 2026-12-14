/**
 * Rebuild the embedded UI the way CI does: frozen installs first, so a
 * stale local node_modules can never produce a dist that CI's
 * `git diff --exit-code -- internal/webui/dist` rejects.
 */
const run = (cmd: string[], cwd: string) => {
  const proc = Bun.spawnSync(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] });
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
};
for (const dir of ["packages/ui", "packages/console", "apps/web"]) {
  run(["bun", "install", "--frozen-lockfile"], dir);
}
run(["bun", "run", "build"], "apps/web");
