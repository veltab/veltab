#!/usr/bin/env bun
/**
 * Generates the TypeScript and Go views of packages/contract/contract.json.
 *
 *   bun packages/contract/scripts/generate.mjs          # write files
 *   bun packages/contract/scripts/generate.mjs --check  # fail if stale
 *
 * Generated outputs (committed):
 *   packages/contract/src/index.ts   (@veltab/contract, used by Cloud)
 *   internal/contract/contract.go    (used by the open-source binary)
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const contractDir = join(here, "..");
const repoRoot = join(contractDir, "..", "..");
const contract = JSON.parse(
  readFileSync(join(contractDir, "contract.json"), "utf8"),
);

const header =
  "Code generated from packages/contract/contract.json by " +
  "packages/contract/scripts/generate.mjs. DO NOT EDIT.";

function jsonSchema(properties) {
  const out = {};
  for (const [name, type] of Object.entries(properties)) {
    out[name] =
      type === "string[]"
        ? { type: "array", items: { type: "string" } }
        : { type };
  }
  return out;
}

const mcpTools = contract.mcpTools.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: {
    type: "object",
    properties: jsonSchema(tool.properties),
    ...(tool.required.length ? { required: tool.required } : {}),
  },
}));

function tsType(type) {
  switch (type) {
    case "string":
      return "string";
    case "string?":
      return "string | null";
    case "integer":
    case "integer?":
      return type.endsWith("?") ? "number | null" : "number";
    case "boolean":
      return "boolean";
    case "string[]":
      return "string[]";
    default:
      return "unknown";
  }
}

const profileFields = contract.profileFields
  .map(
    (f) =>
      `  /** oss: ${f.oss ?? "—"} · cloud: ${f.cloud ?? "—"}${f.note ? ` · ${f.note}` : ""} */\n  ${f.canonical}: ${tsType(f.type)};`,
  )
  .join("\n");

const ts = `// ${header}

/** Contract version; bump on breaking changes. */
export const CONTRACT_VERSION = ${contract.version};

export const DEFAULTS = ${JSON.stringify(contract.defaults, null, 2)} as const;

export const SEMANTICS = ${JSON.stringify(contract.semantics, null, 2)} as const;

/** Capability facts for one fingerprint engine (ADR-0027). */
export interface EngineCapabilities {
  /** Passes strict sign-in gates (e.g. Google); the Chromium engines are rejected. */
  strictSignIn: boolean;
  /** Exposes a direct CDP endpoint for external automation. */
  cdp: boolean;
  /** Supports fake-camera passthrough. */
  camera: boolean;
  /** Exposes a Playwright (Juggler) endpoint for external automation (cloud gateway). */
  playwright: boolean;
}

export interface EngineDefinition {
  id: string;
  /** Brand name shown in the console; never translated. */
  name: string;
  /** The platform primary engine (pre-selected at creation). Exactly one. */
  primary: boolean;
  capabilities: EngineCapabilities;
}

/** The fingerprint engine catalog: creation-time choices and their capability facts. */
export const ENGINES: EngineDefinition[] = ${JSON.stringify(contract.engines, null, 2)};

/** AIP-193 google.rpc status name -> HTTP code. */
export const ERROR_STATUS_HTTP = ${JSON.stringify(contract.errorStatuses, null, 2)} as const;

export type ErrorStatus = keyof typeof ERROR_STATUS_HTTP;

/** AIP-193 error body: { error: { code, message, status, details? } }. */
export interface ApiErrorBody {
  error: {
    code: number;
    message: string;
    status: ErrorStatus;
    details?: {
      "@type": "type.googleapis.com/google.rpc.ErrorInfo";
      reason: string;
      domain: string;
      metadata: Record<string, string>;
    }[];
  };
}

/**
 * Canonical profile fields. Each edition's wire names are recorded in
 * contract.json (profileFields); this is the shared semantic shape.
 */
export interface ProfileResource {
${profileFields}
}

export const PROFILE_FIELDS = ${JSON.stringify(contract.profileFields, null, 2)} as const;

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; items?: { type: string } }>;
    required?: string[];
  };
}

/** The 24 MCP tools, identical in both editions (tools/list). */
export const MCP_TOOLS: McpToolDefinition[] = ${JSON.stringify(mcpTools, null, 2)};

export const MCP_TOOL_NAMES: string[] = MCP_TOOLS.map((tool) => tool.name);
`;

function goString(value) {
  return JSON.stringify(value);
}

function goSchema(tool) {
  const props = Object.entries(tool.properties)
    .map(([name, type]) => {
      const schema =
        type === "string[]"
          ? `map[string]any{"type": "array", "items": map[string]any{"type": "string"}}`
          : `map[string]any{"type": ${goString(type)}}`;
      return `\t\t\t\t${goString(name)}: ${schema},`;
    })
    .join("\n");
  const required = tool.required.length
    ? `\n\t\t\t"required": []string{${tool.required.map(goString).join(", ")}},`
    : "";
  return `map[string]any{\n\t\t\t"type": "object",${required}\n\t\t\t"properties": map[string]any{\n${props}\n\t\t\t},\n\t\t}`;
}

const goTools = contract.mcpTools
  .map(
    (tool) =>
      `\t{\n\t\tName: ${goString(tool.name)},\n\t\tDescription: ${goString(tool.description)},\n\t\tInputSchema: ${goSchema(tool)},\n\t},`,
  )
  .join("\n");

const errorKeyWidth =
  Math.max(...Object.keys(contract.errorStatuses).map((s) => s.length)) + 3;
const goErrors = Object.entries(contract.errorStatuses)
  .map(
    ([status, code]) =>
      `\t${(goString(status) + ":").padEnd(errorKeyWidth)} ${code},`,
  )
  .join("\n");

const goFields = contract.profileFields
  .map(
    (f) =>
      `\t{Canonical: ${goString(f.canonical)}, Type: ${goString(f.type)}, OSS: ${goString(f.oss ?? "")}, Cloud: ${goString(f.cloud ?? "")}},`,
  )
  .join("\n");

const goEngines = contract.engines
  .map(
    (e) =>
      `\t{ID: ${goString(e.id)}, Name: ${goString(e.name)}, Primary: ${e.primary}, StrictSignIn: ${e.capabilities.strictSignIn}, CDP: ${e.capabilities.cdp}, Camera: ${e.capabilities.camera}, Playwright: ${e.capabilities.playwright}},`,
  )
  .join("\n");

const go = `// ${header}

// Package contract holds the API/MCP contract shared with Veltab
// Cloud. The source of truth is packages/contract/contract.json;
// this file is generated from it and must not be edited by hand.
package contract

// Version is the contract version; bump on breaking changes.
const Version = ${contract.version}

// Shared defaults. Both editions must use these values.
const (
	LeaseMinutes        = ${contract.defaults.leaseMinutes}
	IdleStopMinutes     = ${contract.defaults.idleStopMinutes}
	SeedMin             = ${contract.defaults.seedMin}
	SeedMax             = ${contract.defaults.seedMax}
	ScreenshotQuality   = ${contract.defaults.screenshotQuality}
	TakeoverDefault     = ${goString(contract.defaults.takeoverDefaultMode)}
	MCPMaxBodyBytes     = ${contract.defaults.mcpMaxBodyBytes}
	MaxSnapshotsPerProfile = ${contract.defaults.maxSnapshotsPerProfile}
	WaitForMaxTimeoutMs = ${contract.defaults.waitForMaxTimeoutMs}
)

// ErrorStatusHTTP maps AIP-193 google.rpc status names to HTTP codes.
var ErrorStatusHTTP = map[string]int{
${goErrors}
}

// HTTPErrorStatus is the reverse lookup used when a handler only
// knows the HTTP code. 409 maps to ABORTED; name conflicts use
// ALREADY_EXISTS explicitly.
var HTTPErrorStatus = map[int]string{
	400: "INVALID_ARGUMENT",
	401: "UNAUTHENTICATED",
	403: "PERMISSION_DENIED",
	404: "NOT_FOUND",
	409: "ABORTED",
	412: "FAILED_PRECONDITION",
	429: "RESOURCE_EXHAUSTED",
	500: "INTERNAL",
	503: "UNAVAILABLE",
}

// ProfileField records one canonical profile field and each
// edition's wire name (empty when the edition does not expose it).
type ProfileField struct {
	Canonical string
	Type      string
	OSS       string
	Cloud     string
}

// ProfileFields is the canonical profile resource shape.
var ProfileFields = []ProfileField{
${goFields}
}

// Engine is one fingerprint engine in the shared catalog:
// the creation-time choices and their capability facts (ADR-0027).
type Engine struct {
	ID           string
	Name         string
	Primary      bool
	StrictSignIn bool
	CDP          bool
	Camera       bool
	Playwright   bool
}

// Engines is the fingerprint engine catalog, in choice order.
var Engines = []Engine{
${goEngines}
}

// MCPTool is one MCP tool definition served by tools/list.
type MCPTool struct {
	Name        string         \`json:"name"\`
	Description string         \`json:"description"\`
	InputSchema map[string]any \`json:"inputSchema"\`
}

// MCPTools is the 22-tool MCP surface, identical in both editions.
var MCPTools = []MCPTool{
${goTools}
}
`;

// Generated Go is gofmt-formatted (CI sets up Go in both repos); the
// committed file is the formatted form. gofmt is required: silently
// falling back to unformatted output would make --check report a
// false "stale" for contract.go, so fail loudly instead.
function gofmt(source) {
  try {
    return execFileSync("gofmt", [], { input: source, encoding: "utf8" });
  } catch (error) {
    if (error.code === "ENOENT") {
      console.error(
        "error: gofmt not found on PATH. Install Go (which provides " +
          "gofmt) or add its bin directory to PATH, e.g. " +
          'export PATH="$HOME/.local/go/bin:$PATH", then re-run.',
      );
    } else {
      const detail = error.stderr?.toString().trim();
      console.error(
        `error: gofmt failed${detail ? `: ${detail}` : `: ${error.message}`}`,
      );
    }
    process.exit(1);
  }
}

const outputs = [
  { path: join(contractDir, "src", "index.ts"), content: ts },
  { path: join(repoRoot, "internal", "contract", "contract.go"), content: gofmt(go) },
];

const check = process.argv.includes("--check");
let stale = false;
for (const output of outputs) {
  let current = "";
  try {
    current = readFileSync(output.path, "utf8");
  } catch {
    current = "";
  }
  if (current !== output.content) {
    stale = true;
    if (check) {
      console.error(`stale: ${output.path}`);
    } else {
      writeFileSync(output.path, output.content);
      console.log(`wrote ${output.path}`);
    }
  }
}
if (check && stale) {
  console.error(
    "Generated contract files are stale. Run: bun packages/contract/scripts/generate.mjs",
  );
  process.exit(1);
}
if (!stale) console.log("contract generated files up to date");
