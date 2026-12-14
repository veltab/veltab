/** Install dependencies for every JS workspace (apps/web + shared packages). */
for (const dir of ["apps/web", "packages/ui", "packages/console"]) {
  console.log(`\n> ${dir}: bun install --frozen-lockfile`);
  const proc = Bun.spawnSync(["bun", "install", "--frozen-lockfile"], {
    cwd: dir,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
}
