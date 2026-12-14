/** Fail if any of the given Go files is not gofmt-clean (used by the pre-commit hook). */
const files = process.argv.slice(2);
if (files.length === 0) process.exit(0);
const out = Bun.spawnSync(["gofmt", "-l", ...files]).stdout.toString().trim();
if (out) {
  console.error(`gofmt needed (run: bun run fmt):\n${out}`);
  process.exit(1);
}
