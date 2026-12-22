#!/usr/bin/env bun
/**
 * The full gate (CI runs it verbatim): typecheck every package,
 * run package tests, verify the contract invariants and the UI
 * rules. `--fast` skips tests (typecheck + rules only); use it as
 * the daily signal while iterating.
 */
const fast = process.argv.includes("--fast");
const typecheckOnly = process.argv.includes("--typecheck-only");

const packages = [
  "packages/contract",
  "packages/host",
  "packages/browser",
  "packages/gateway",
  "packages/ui",
  "packages/console",
];

let failed = false;

for (const pkg of packages) {
  process.stdout.write(`typecheck ${pkg} ... `);
  const proc = Bun.spawnSync({
    cmd: ["bun", "run", "typecheck"],
    cwd: pkg,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    failed = true;
    console.log("FAIL");
    console.error(new TextDecoder().decode(proc.stderr));
    console.error(new TextDecoder().decode(proc.stdout));
  } else {
    console.log("ok");
  }
}

if (!fast && !typecheckOnly) {
  process.stdout.write("tests ... ");
  const test = Bun.spawnSync({
    cmd: ["bun", "test", "packages"],
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = new TextDecoder().decode(test.stderr) + new TextDecoder().decode(test.stdout);
  if (test.exitCode !== 0) {
    failed = true;
    console.log("FAIL");
    console.error(out.slice(-8000));
  } else {
    console.log("ok");
  }
}

if (!typecheckOnly) {
  process.stdout.write("contract ... ");
  const contract = Bun.spawnSync({
    cmd: ["bun", "run", "check"],
    cwd: "packages/contract",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (contract.exitCode !== 0) {
    failed = true;
    console.log("FAIL");
    console.error(new TextDecoder().decode(contract.stderr));
    console.error(new TextDecoder().decode(contract.stdout));
  } else {
    console.log("ok");
  }

  process.stdout.write("ui-rules ... ");
  const ui = Bun.spawnSync({
    cmd: ["bun", "scripts/check-ui.mjs"],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (ui.exitCode !== 0) {
    failed = true;
    console.log("FAIL");
    console.error(new TextDecoder().decode(ui.stderr));
  } else {
    console.log("ok");
  }
}

if (failed) {
  console.error("check FAILED");
  process.exit(1);
}
console.log("check ok");
