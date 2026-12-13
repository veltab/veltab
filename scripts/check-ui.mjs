#!/usr/bin/env bun
/**
 * UI rules check (see AGENTS.md "UI rules"):
 *  - no raw color values (hex / rgb / rgba) outside
 *    packages/ui/src/globals.css — use semantic utilities or
 *    --vt-* tokens;
 *  - no bare controls (<button>/<select>/<textarea>, <input>
 *    other than type="file") — compose @veltab/ui shadcn
 *    components instead.
 * Legacy shell.css/components.css are exempt: they remain only for
 * Cloud pages that still import them and are not used by the pilot.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN = ["apps/web/src", "packages/console/src"];
const EXEMPT = new Set([
  "packages/console/src/shell.css",
  "packages/console/src/components.css",
]);
const failures = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(tsx?|css)$/.test(entry)) check(path);
  }
}

function check(path) {
  const rel = path.slice(root.length + 1);
  if (EXEMPT.has(rel)) return;
  const lines = readFileSync(path, "utf8").split("\n");
  lines.forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    if (/#[0-9a-fA-F]{3,8}\b/.test(line) && !line.includes("seed"))
      failures.push(`${at} raw hex color: ${line.trim()}`);
    if (/\brgba?\(/.test(line))
      failures.push(`${at} raw rgb/rgba color: ${line.trim()}`);
    if (/<(button|select|textarea)[\s>]/.test(line))
      failures.push(`${at} bare control, use @veltab/ui: ${line.trim()}`);
    if (/<input[\s>]/.test(line)) {
      const window = lines.slice(i, i + 4).join(" ");
      if (!window.includes('type="file"'))
        failures.push(`${at} bare <input>, use @veltab/ui: ${line.trim()}`);
    }
  });
}

for (const dir of SCAN) walk(join(root, dir));

if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log("ok   UI rules (no raw colors, no bare controls)");
