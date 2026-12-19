/**
 * Extension zip handling: locate the shallowest manifest.json
 * (stripping any wrapping folder), derive the server-side install
 * name from the manifest, and unpack entries within the extension
 * root. Ported from the Go agent (internal/profile/extensions.go);
 * size caps mirror the sidecar's SIDECAR_LIMITS.
 */

import { unzipSync, strFromU8 } from "fflate";
import { SIDECAR_LIMITS } from "@veltab/contract";
import { ValidationError } from "./model";

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Read a zip's regular-file entries, rejecting path traversal. */
export function readZip(zipData: Uint8Array): ZipEntry[] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zipData);
  } catch {
    throw new ValidationError("invalid zip");
  }
  const out: ZipEntry[] = [];
  for (const [rawName, data] of Object.entries(files)) {
    if (rawName.includes("..")) {
      throw new ValidationError(`invalid zip entry path ${JSON.stringify(rawName)}`);
    }
    const name = rawName.replace(/^\.\//, "").replace(/\/$/, "");
    if (name === "") continue;
    out.push({ name, data });
  }
  return out;
}

function cleanPath(name: string): string {
  // Mirror the Go filepath.Clean("/"+name) minus leading slash.
  return name
    .replace(/\/+/g, "/")
    .replace(/^\//, "")
    .replace(/(?<=\/)\.\//g, "")
    .replace(/\/$/, "");
}

/**
 * Derive the install directory name from the manifest's name
 * field. Localized names (__MSG_...__) and unusable names fall
 * back to a content hash so reinstalling the same zip updates in
 * place.
 */
export async function extensionNameFromManifest(
  manifestName: string,
  zipData: Uint8Array,
): Promise<string> {
  const name = manifestName.toLowerCase().trim();
  if (!name.startsWith("__msg_")) {
    let slug = "";
    let lastDash = true;
    for (const char of name) {
      if (/[a-z0-9_]/.test(char)) {
        slug += char;
        lastDash = false;
      } else if (!lastDash) {
        slug += "-";
        lastDash = true;
      }
    }
    slug = slug.replace(/^[-_]+|[-_]+$/g, "");
    if (slug.length > 48) slug = slug.slice(0, 48).replace(/^[-_]+|[-_]+$/g, "");
    if (slug.length >= 2 && SIDECAR_LIMITS.extensionName.test(slug)) {
      return slug;
    }
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    zipData.slice().buffer as ArrayBuffer,
  );
  const hex = [...new Uint8Array(digest).subarray(0, 4)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `ext-${hex}`;
}

export interface ExtensionPlan {
  /** Server-derived install name. */
  name: string;
  /** Files to place under data/extensions/<name>/ (root stripped). */
  files: ZipEntry[];
}

/**
 * Plan an extension install from its zip: find the shallowest
 * manifest.json, derive the name, and collect the files inside the
 * extension root with the size caps enforced.
 */
export function planExtensionInstall(zipData: Uint8Array): Promise<ExtensionPlan> {
  const entries = readZip(zipData);
  let manifestDir = "";
  let manifestName = "";
  let found = false;
  for (const entry of entries) {
    const clean = cleanPath(entry.name);
    if (clean !== "manifest.json" && !clean.endsWith("/manifest.json")) continue;
    const dir = clean.slice(0, clean.length - "manifest.json".length);
    if (found && dir.length >= manifestDir.length) continue;
    const parsed = JSON.parse(strFromU8(entry.data)) as { name?: string };
    manifestDir = dir;
    manifestName = parsed.name ?? "";
    found = true;
  }
  if (!found) {
    return Promise.reject(new ValidationError("zip does not contain manifest.json"));
  }
  let total = 0;
  const files: ZipEntry[] = [];
  for (const entry of entries) {
    const clean = cleanPath(entry.name);
    if (clean === "" || clean === ".") continue;
    let relative = clean;
    if (manifestDir !== "") {
      if (!clean.startsWith(manifestDir)) continue; // outside the root
      relative = clean.slice(manifestDir.length);
      if (relative === "") continue;
    }
    if (entry.data.byteLength > SIDECAR_LIMITS.maxExtensionFileBytes) {
      return Promise.reject(
        new ValidationError(`extension file ${JSON.stringify(relative)} exceeds size limit`),
      );
    }
    total += entry.data.byteLength;
    if (total > SIDECAR_LIMITS.maxExtensionTotalBytes) {
      return Promise.reject(
        new ValidationError("extension archive exceeds the uncompressed size limit"),
      );
    }
    files.push({ name: relative, data: entry.data });
  }
  return extensionNameFromManifest(manifestName, zipData).then((name) => ({
    name,
    files,
  }));
}

export function isValidExtensionName(name: string): boolean {
  return SIDECAR_LIMITS.extensionName.test(name);
}
