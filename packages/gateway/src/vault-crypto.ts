/**
 * Secure store envelope encryption (the mechanism of cloud
 * ADR-0032, shared by both editions).
 *
 * The master key (KEK) is base64 of exactly 32 bytes, from the
 * edition's configuration. Every entry gets a fresh random
 * 32-byte data key (DEK); the secret payload is sealed with the
 * DEK under AES-256-GCM, and the DEK is wrapped with the KEK
 * under AES-256-GCM. Stored format (base64url segments):
 *
 *   vault:v1:<wrappedDek>.<dekIv>.<payloadIv>.<payloadCt>
 *
 * (The `vault:v1:` blob prefix is a stored-format identifier,
 * shared with the cloud edition so blobs stay interchangeable;
 * it is not user-visible copy.)
 *
 * There is deliberately no plaintext fallback: a missing or
 * malformed master key makes the secure store unavailable,
 * never silently plaintext.
 */
import { ApiError } from "./errors";

const VAULT_PREFIX = "vault:v1:";
const KEY_BYTES = 32;
const IV_BYTES = 12;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(segment: string): Uint8Array {
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function base64Decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export function vaultUnavailable(): ApiError {
  return new ApiError(
    "UNAVAILABLE",
    "Secure store is not configured on this deployment.",
    "VAULT_NOT_CONFIGURED",
  );
}

/**
 * Parses and validates the master key. Returns null when the
 * secret is unset or malformed — callers must treat null as
 * "secure store unavailable", never as a cue to store plaintext.
 */
export function parseVaultMasterKey(secret: string | undefined): Uint8Array | null {
  if (!secret) return null;
  try {
    const bytes = base64Decode(secret.trim());
    return bytes.length === KEY_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

async function importAesKey(
  bytes: Uint8Array,
  usages: ("encrypt" | "decrypt")[],
): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bytes as BufferSource, "AES-GCM", false, usages);
}

async function aesGcmEncrypt(
  keyBytes: Uint8Array,
  plaintext: Uint8Array,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await importAesKey(keyBytes, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    plaintext as BufferSource,
  );
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

async function aesGcmDecrypt(
  keyBytes: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const key = await importAesKey(keyBytes, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource,
  );
  return new Uint8Array(plaintext);
}

/** Seals a secret payload string under a fresh per-entry DEK. */
export async function sealVaultPayload(masterKey: Uint8Array, payload: string): Promise<string> {
  const dek = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const wrapped = await aesGcmEncrypt(masterKey, dek);
  const sealed = await aesGcmEncrypt(dek, new TextEncoder().encode(payload));
  return [
    VAULT_PREFIX + base64UrlEncode(wrapped.ciphertext),
    base64UrlEncode(wrapped.iv),
    base64UrlEncode(sealed.iv),
    base64UrlEncode(sealed.ciphertext),
  ].join(".");
}

/**
 * Opens a `vault:v1:` blob. Throws on any tampering or format
 * drift — GCM authentication failure is a hard error, never a
 * partial plaintext.
 */
export async function openVaultPayload(masterKey: Uint8Array, sealed: string): Promise<string> {
  if (!sealed.startsWith(VAULT_PREFIX)) {
    throw new Error("unsupported vault payload format");
  }
  const parts = sealed.slice(VAULT_PREFIX.length).split(".");
  if (parts.length !== 4) throw new Error("malformed vault payload");
  const [wrappedDek, dekIv, payloadIv, payloadCt] = parts.map(base64UrlDecode);
  const dek = await aesGcmDecrypt(masterKey, dekIv!, wrappedDek!);
  if (dek.length !== KEY_BYTES) throw new Error("malformed vault data key");
  const plaintext = await aesGcmDecrypt(dek, payloadIv!, payloadCt!);
  return new TextDecoder().decode(plaintext);
}
