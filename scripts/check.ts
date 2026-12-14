/** Everything CI runs, locally. Stops at the first failing step. */
type Step = { name: string; cmd: string[]; cwd?: string };

const gofmt = Bun.spawnSync(["gofmt", "-l", "./cmd", "./internal"]);
const unformatted = gofmt.stdout.toString().trim();
if (unformatted) {
  console.error(`gofmt needed (run: bun run fmt):\n${unformatted}`);
  process.exit(1);
}

const steps: Step[] = [
  { name: "go vet", cmd: ["go", "vet", "./..."] },
  { name: "go test -race", cmd: ["go", "test", "-race", "-count=1", "./..."] },
  { name: "UI rules", cmd: ["bun", "scripts/check-ui.mjs"] },
  { name: "contract", cmd: ["bun", "packages/contract/scripts/check.mjs"] },
  { name: "console tests", cmd: ["bun", "test"], cwd: "packages/console" },
  { name: "web typecheck", cmd: ["bun", "run", "typecheck"], cwd: "apps/web" },
];

for (const step of steps) {
  console.log(`\n> ${step.name}`);
  const proc = Bun.spawnSync(step.cmd, {
    cwd: step.cwd,
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (proc.exitCode !== 0) {
    console.error(`\nFAILED: ${step.name}`);
    process.exit(proc.exitCode ?? 1);
  }
}
console.log("\nall checks passed");
