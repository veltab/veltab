#!/usr/bin/env bun
/**
 * Contract / feature-matrix / i18n consistency check.
 *
 *   bun packages/contract/scripts/check.mjs [--oss <root>] [--cloud <root>]
 *   bun node_modules/@veltab/contract/scripts/check.mjs --edition cloud --root .
 *
 * Defaults: --oss is this repo (relative to the script). Cloud consumes
 * this package as a versioned dependency (see ADR-0006) and runs the
 * cloud-edition mode against its own tree; the contract and feature
 * matrix come from the installed package, so both editions are checked
 * against the same pinned contract. Any inconsistency exits 1.
 *
 * Checks:
 *  1. Generated TS/Go contract files are fresh.
 *  2. Feature matrix schema: unique ids, valid statuses, reasons for
 *     na/planned, and evidence strings present in that edition's code.
 *  3. MCP surface: both editions serve the contract tools (generated
 *     Go table / imported MCP_TOOLS), no divergent hardcoded tool names.
 *  4. i18n: every locale in packages/console has identical keys.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function argValue(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? resolve(args[i + 1]) : null;
}
const editionIndex = args.indexOf("--edition");
const edition = editionIndex >= 0 ? args[editionIndex + 1] : null;
const cloudOnly = edition === "cloud";
const ossRoot = cloudOnly
  ? null
  : (argValue("--oss") ?? resolve(here, "..", "..", ".."));
const cloudRoot = cloudOnly ? (argValue("--root") ?? process.cwd()) : argValue("--cloud");
const contractDir = resolve(here, "..");

const failures = [];
function fail(message) {
  failures.push(message);
  console.error(`FAIL ${message}`);
}
function ok(message) {
  console.log(`ok   ${message}`);
}

const contract = JSON.parse(
  readFileSync(join(contractDir, "contract.json"), "utf8"),
);
const matrix = JSON.parse(
  readFileSync(join(contractDir, "feature-matrix.json"), "utf8"),
);

// 1. Generated files fresh (open-source tree only; the published
// package ships the generated TypeScript view as-is).
if (!cloudOnly) try {
  execFileSync(
    "bun",
    [join(ossRoot, "packages/contract/scripts/generate.mjs"), "--check"],
    { stdio: "pipe" },
  );
  ok("generated contract files fresh");
} catch (error) {
  fail(`generated contract files stale: ${error.stdout ?? ""}${error.stderr ?? ""}`);
}

// Code corpus per edition (implementation only: no docs, tests, vendor,
// build output, or the contract/matrix themselves).
const SKIP_DIRS = new Set([
  "node_modules", "vendor", "dist", ".git", ".cloudflare", "docs",
  ".next", "coverage",
]);
function corpus(root) {
  const chunks = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        if (path.endsWith("packages/contract")) continue;
        walk(path);
      } else if (/\.(go|ts|tsx|js|mjs|css|json|ya?ml|toml)$/.test(entry)) {
        if (/(_test\.go|\.test\.ts)$/.test(entry)) continue;
        if (entry === "feature-matrix.json" || entry === "contract.json") continue;
        chunks.push(readFileSync(path, "utf8"));
      }
    }
  };
  walk(root);
  return chunks.join("\n");
}
const corpora = cloudOnly ? {} : { oss: corpus(ossRoot) };
if (cloudRoot) corpora.cloud = corpus(cloudRoot);

// 2. Feature matrix.
const ids = new Set();
for (const feature of matrix.features) {
  if (ids.has(feature.id)) fail(`matrix: duplicate feature id ${feature.id}`);
  ids.add(feature.id);
  for (const edition of ["oss", "cloud"]) {
    const side = feature[edition];
    if (!side || !["done", "na", "planned"].includes(side.status)) {
      fail(`matrix: ${feature.id}.${edition} has invalid status`);
      continue;
    }
    if (side.status !== "done" && !side.reason) {
      fail(`matrix: ${feature.id}.${edition} is ${side.status} without a reason`);
    }
    if (side.status === "done") {
      if (!side.evidence) {
        fail(`matrix: ${feature.id}.${edition} is done without evidence`);
      } else if (corpora[edition] && !corpora[edition].includes(side.evidence)) {
        fail(
          `matrix: ${feature.id}.${edition} evidence not found in code: ${JSON.stringify(side.evidence)}`,
        );
      }
    }
  }
}
if (!failures.length) ok(`feature matrix (${matrix.features.length} features)`);

// 2b. Engine catalog ↔ the feature matrix's per-engine capability
// facts: a feature that marks an engine "na" must match a false
// capability flag in the catalog, and vice versa.
const catalog = contract.engines ?? [];
if (catalog.filter((e) => e.primary).length !== 1) {
  fail("engines: catalog must mark exactly one primary engine");
}
if (new Set(catalog.map((e) => e.id)).size !== catalog.length) {
  fail("engines: duplicate engine id in catalog");
}
const capabilityByFeature = {
  "cdp-endpoint": "cdp",
  "camera-passthrough": "camera",
};
for (const feature of matrix.features) {
  const capability = capabilityByFeature[feature.id];
  if (!capability || !feature.engines) continue;
  for (const [engineId, side] of Object.entries(feature.engines)) {
    const entry = catalog.find((e) => e.id === engineId);
    if (!entry) {
      fail(
        `engines: feature ${feature.id} references unknown engine ${engineId}`,
      );
      continue;
    }
    if ((side.status === "na") === entry.capabilities[capability]) {
      fail(
        `engines: ${engineId}.${capability}=${entry.capabilities[capability]} contradicts feature ${feature.id} status ${side.status}`,
      );
    }
  }
}
if (!failures.length) ok(`engine catalog (${catalog.length} engines)`);

// 3. MCP surface.
const contractTools = contract.mcpTools.map((t) => t.name).sort();
if (contractTools.length !== 25) {
  fail(`contract: expected 25 MCP tools, got ${contractTools.length}`);
}
if (!cloudOnly) {
  const goGenerated = readFileSync(
    join(ossRoot, "internal/contract/contract.go"),
    "utf8",
  );
  const goTools = [...goGenerated.matchAll(/Name:\s*"(veltab_[a-z_]+)"/g)]
    .map((m) => m[1])
    .sort();
  if (JSON.stringify(goTools) !== JSON.stringify(contractTools)) {
    fail("mcp: generated Go tool table diverges from contract");
  }
  if (!corpora.oss.includes("contract.MCPTools")) {
    fail("mcp: open-source server does not serve contract.MCPTools");
  }
}
if (cloudRoot) {
  if (!corpora.cloud.includes("MCP_TOOLS")) {
    fail("mcp: Cloud does not import MCP_TOOLS from @veltab/contract");
  }
  // Any hardcoded tool names in Cloud code must be contract tools.
  // Tool-name positions only (case labels / name fields), so
  // unrelated identifiers like Stripe meter names don't false-fire.
  const hardcoded = new Set(
    [
      ...corpora.cloud.matchAll(
        /(?:case|name:)\s*"(veltab_[a-z_]+)"/g,
      ),
    ].map((m) => m[1]),
  );
  for (const name of hardcoded) {
    if (!contractTools.includes(name)) {
      fail(`mcp: Cloud hardcodes non-contract tool ${name}`);
    }
  }
}
if (!failures.length)
  ok(`mcp tool surface (25 tools${cloudOnly ? ", cloud" : ", both editions"})`);

// 4. i18n key alignment across shared console locales (OSS tree only;
// Cloud pins the same console package version this contract shipped with).
const i18nDir = cloudOnly ? null : join(ossRoot, "packages/console/src/i18n");
const localeKeys = {};
for (const file of i18nDir ? readdirSync(i18nDir) : []) {
  if (!file.endsWith(".ts") || file === "index.ts" || file === "types.ts") {
    continue;
  }
  const text = readFileSync(join(i18nDir, file), "utf8");
  localeKeys[file] = new Set(
    [...text.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]),
  );
}
const locales = Object.entries(localeKeys);
if (locales.length > 1) {
  const [baseFile, baseKeys] = locales[0];
  for (const [file, keys] of locales.slice(1)) {
    const missing = [...baseKeys].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !baseKeys.has(k));
    if (missing.length || extra.length) {
      fail(
        `i18n: ${file} vs ${baseFile} missing=${missing.join(",")} extra=${extra.join(",")}`,
      );
    }
  }
}
if (!cloudOnly && !failures.length)
  ok(`i18n keys aligned (${locales.length} locales)`);

// Defaults sanity: the values both editions promise in copy/docs.
const d = contract.defaults;
if (d.leaseMinutes !== 10 || d.idleStopMinutes !== 30 || d.seedMax !== 2 ** 31 - 1 || d.maxSnapshotsPerProfile !== 10) {
  fail("contract: defaults drifted from lease 10 / idle 30 / seed 2^31-1 / max snapshots 10");
}

if (failures.length) {
  console.error(`\n${failures.length} contract check failure(s)`);
  process.exit(1);
}
console.log("\ncontract check passed");
