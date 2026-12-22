/**
 * Structured debug logging for the node data-plane upgrade path.
 * Emits one JSON line per event; header values are reduced to a
 * length and an 8-hex-character SHA-256 digest so secrets never
 * reach the logs.
 */

import { createHash } from "node:crypto";

export function dataPlaneDebug(
  component: string,
  event: string,
  fields: Record<string, unknown>,
): void {
  console.log(JSON.stringify({ level: "debug", component, event, ...fields }));
}

export function valueDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

export function headerDigest(
  headers: Record<string, string> | [string, string][],
): { name: string; len: number; sha256: string }[] {
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  return entries.map(([name, value]) => ({
    name: name.toLowerCase(),
    len: value.length,
    sha256: valueDigest(value),
  }));
}
