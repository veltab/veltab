#!/usr/bin/env bun
/**
 * Contract / feature-matrix / i18n consistency check.
 *
 *   bun packages/contract/scripts/check.ts [--oss <root>] [--cloud <root>]
 *   bun node_modules/@veltab/contract/scripts/check.ts --edition cloud --root .
 *
 * Defaults: --oss is this repo (relative to the script). The feature
 * matrix registers the open-source edition only (content boundary:
 * this repo holds the open-source product itself; the hosted
 * edition keeps its own records on the private side). The
 * --edition cloud / --cloud modes remain for the MCP-surface and
 * engine-catalog checks against an external tree. Any
 * inconsistency exits 1.
 *
 * Checks:
 *  1. Feature matrix schema: unique ids, valid statuses, reasons for
 *     na/planned, and evidence strings present in that edition's code.
 *  2. Engine catalog invariants: unique ids, valid per-edition
 *     defaults, and agreement with the matrix's per-engine capability
 *     facts.
 *  3. MCP surface: the edition imports MCP_TOOLS from this package
 *     and hardcodes no divergent tool names.
 *  4. i18n: every locale in packages/console has identical keys.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ENGINE,
  ENGINES,
  MCP_TOOLS,
  type EngineCapabilities,
} from "../src/index";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function argValue(flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 ? resolve(args[i + 1]!) : null;
}
const editionIndex = args.indexOf("--edition");
const edition = editionIndex >= 0 ? args[editionIndex + 1] : null;
const cloudOnly = edition === "cloud";
const ossRoot = cloudOnly
  ? null
  : (argValue("--oss") ?? resolve(here, "..", "..", ".."));
const cloudRoot = cloudOnly
  ? (argValue("--root") ?? process.cwd())
  : argValue("--cloud");

const failures: string[] = [];
function fail(message: string) {
  failures.push(message);
  console.error(`FAIL ${message}`);
}
function ok(message: string) {
  console.log(`ok   ${message}`);
}

const matrix = JSON.parse(
  readFileSync(join(here, "..", "feature-matrix.json"), "utf8"),
) as FeatureMatrix;

interface FeatureMatrix {
  features: {
    id: string;
    name: string;
    oss?: MatrixSide;
    cloud?: MatrixSide;
    engines?: Record<string, MatrixSide>;
  }[];
}
interface MatrixSide {
  status: "done" | "na" | "planned";
  reason?: string;
  evidence?: string;
}

// Code corpus per edition (implementation only: no docs, tests, vendor,
// build output, or the matrix itself).
const SKIP_DIRS = new Set([
  "node_modules",
  "vendor",
  "dist",
  ".git",
  ".cloudflare",
  "docs",
  ".next",
  "coverage",
  "image",
  "kasm-client",
]);
function corpus(root: string): string {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        if (path.endsWith("packages/contract")) continue;
        walk(path);
      } else if (/\.(ts|tsx|js|mjs|css|json|ya?ml|toml)$/.test(entry)) {
        if (/\.test\.tsx?$/.test(entry)) continue;
        if (entry === "feature-matrix.json") continue;
        chunks.push(readFileSync(path, "utf8"));
      }
    }
  };
  walk(root);
  return chunks.join("\n");
}
const corpora: Record<string, string> = {};
if (ossRoot) corpora.oss = corpus(ossRoot);
if (cloudRoot) corpora.cloud = corpus(cloudRoot);

// 1. Feature matrix.
const ids = new Set<string>();
for (const feature of matrix.features) {
  if (ids.has(feature.id)) fail(`matrix: duplicate feature id ${feature.id}`);
  ids.add(feature.id);
  for (const editionName of ["oss", "cloud"] as const) {
    const side = feature[editionName];
    if (!side) {
      // The matrix carries the open-source edition only; a cloud
      // side is never present. The oss side is mandatory.
      if (editionName === "oss") {
        fail(`matrix: ${feature.id}.oss has invalid status`);
      }
      continue;
    }
    if (!["done", "na", "planned"].includes(side.status)) {
      fail(`matrix: ${feature.id}.${editionName} has invalid status`);
      continue;
    }
    if (side.status !== "done" && !side.reason) {
      fail(`matrix: ${feature.id}.${editionName} is ${side.status} without a reason`);
    }
    if (side.status === "done") {
      if (!side.evidence) {
        fail(`matrix: ${feature.id}.${editionName} is done without evidence`);
      } else if (corpora[editionName] && !corpora[editionName].includes(side.evidence)) {
        fail(
          `matrix: ${feature.id}.${editionName} evidence not found in code: ${JSON.stringify(side.evidence)}`,
        );
      }
    }
  }
}
if (!failures.length) ok(`feature matrix (${matrix.features.length} features)`);

// 2. Engine catalog invariants.
if (new Set(ENGINES.map((e) => e.id)).size !== ENGINES.length) {
  fail("engines: duplicate engine id in catalog");
}
if (!ENGINES.some((e) => e.id === DEFAULT_ENGINE)) {
  fail("engines: DEFAULT_ENGINE is not a catalog engine");
}
const capabilityByFeature: Record<string, keyof EngineCapabilities> = {
  "cdp-endpoint": "cdp",
  "camera-passthrough": "camera",
  "google-sign-in": "strictSignIn",
};
for (const feature of matrix.features) {
  const capability = capabilityByFeature[feature.id];
  if (!capability || !feature.engines) continue;
  for (const [engineId, side] of Object.entries(feature.engines)) {
    const entry = ENGINES.find((e) => e.id === engineId);
    if (!entry) {
      fail(`engines: feature ${feature.id} references unknown engine ${engineId}`);
      continue;
    }
    if ((side.status === "na") === entry.capabilities[capability]) {
      fail(
        `engines: ${engineId}.${capability}=${entry.capabilities[capability]} contradicts feature ${feature.id} status ${side.status}`,
      );
    }
  }
}
if (!failures.length) ok(`engine catalog (${ENGINES.length} engines)`);

// 3. MCP surface. The import requirement only fires for editions
// that declare the surface done (a rebuilt edition that has not
// landed its gateway yet reads planned in the matrix).
const contractTools = MCP_TOOLS.map((t) => t.name).sort();
if (contractTools.length !== 25) {
  fail(`contract: expected 25 MCP tools, got ${contractTools.length}`);
}
const mcpDone = new Map<string, boolean>(
  matrix.features
    .filter((feature) => feature.id === "mcp-tools")
    .flatMap((feature) =>
      (["oss", "cloud"] as const).map(
        (editionName) =>
          [editionName, feature[editionName]?.status === "done"] as const,
      ),
    ),
);
for (const [editionName, text] of Object.entries(corpora)) {
  const requiresSurface = mcpDone.get(editionName) ?? true;
  if (requiresSurface && !text.includes("MCP_TOOLS")) {
    fail(`mcp: ${editionName} does not import MCP_TOOLS from @veltab/contract`);
  }
  // Any hardcoded tool names in edition code must be contract tools.
  // Tool-name positions only (case labels / name fields), so
  // unrelated identifiers like external billing meter names don't false-fire.
  const hardcoded = new Set(
    [...text.matchAll(/(?:case|name:)\s*"(veltab_[a-z_]+)"/g)].map(
      (m) => m[1]!,
    ),
  );
  for (const name of hardcoded) {
    if (!contractTools.includes(name)) {
      fail(`mcp: ${editionName} hardcodes non-contract tool ${name}`);
    }
  }
}
if (!failures.length)
  ok(`mcp tool surface (${contractTools.length} tools${cloudOnly ? ", cloud" : ", oss edition"})`);

// 4. i18n key alignment across shared console locales (OSS tree only;
// Cloud pins the same console package version this contract shipped with).
const i18nDir = cloudOnly ? null : join(ossRoot!, "packages/console/src/i18n");
const localeFiles = i18nDir
  ? readdirSync(i18nDir).filter(
      (file) =>
        file.endsWith(".ts") && file !== "index.ts" && file !== "types.ts",
    )
  : [];
const localeKeys: Record<string, Set<string>> = {};
for (const file of localeFiles) {
  const text = readFileSync(join(i18nDir!, file), "utf8");
  localeKeys[file] = new Set(
    [...text.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]!),
  );
}
const locales = Object.entries(localeKeys);
if (locales.length > 1) {
  const [baseFile, baseKeys] = locales[0]!;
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

if (failures.length) {
  console.error(`\n${failures.length} contract check failure(s)`);
  process.exit(1);
}
console.log("\ncontract check passed");
