/**
 * The local gate. Two modes (docs: CONTRIBUTING.md "Branching and
 * checks", ADR-0008):
 *
 * - `bun run check` — the full gate, mirroring CI's check jobs:
 *   Go tests run with `-count=1` (test cache bypassed).
 * - `bun run check:fast` — the daily gate: identical steps, but Go
 *   tests keep the test cache, so unchanged packages are not
 *   re-run, and the TypeScript typechecks are incremental.
 *
 * The heavy CI-only layers (container image builds, the committed
 * `internal/webui/dist` diff) stay in CI; they are deploy checks,
 * not code gates. Stops at the first failing step.
 */
type Step = { name: string; cmd: string[]; cwd?: string };

const fast = Bun.argv.includes("--fast");

const gofmt = Bun.spawnSync(["gofmt", "-l", "./cmd", "./internal"]);
const unformatted = gofmt.stdout.toString().trim();
if (unformatted) {
  console.error(`gofmt needed (run: bun run fmt):\n${unformatted}`);
  process.exit(1);
}

const steps: Step[] = [
  { name: "go vet", cmd: ["go", "vet", "./..."] },
  fast
    ? { name: "go test -race (cached)", cmd: ["go", "test", "-race", "./..."] }
    : { name: "go test -race", cmd: ["go", "test", "-race", "-count=1", "./..."] },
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
console.log(`\nall checks passed (${fast ? "fast" : "full"})`);
