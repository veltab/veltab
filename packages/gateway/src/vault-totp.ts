/**
 * RFC 6238 TOTP (HMAC-SHA1, 30s period, 6 digits) over a base32
 * shared secret stored only inside the secure store's sealed
 * payload. Same implementation as the cloud edition.
 */
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function normalizeTotpSecret(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new Error("totpSecret must be a base32 string.");
  }
  const normalized = value
    .trim()
    .replaceAll(" ", "")
    .replaceAll("-", "")
    .toUpperCase()
    .replace(/=+$/, "");
  if (normalized.length < 16 || normalized.length > 128) {
    throw new Error("totpSecret must be 16-128 base32 characters.");
  }
  if (!/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error("totpSecret must contain only base32 characters (A-Z, 2-7).");
  }
  return normalized;
}

export function decodeBase32(secret: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secret) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("invalid base32 secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

async function hmacSha1(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, message as BufferSource);
  return new Uint8Array(signature);
}

export async function totpAt(
  secret: string,
  atMs: number = Date.now(),
): Promise<{ code: string; remainingSeconds: number; period: number }> {
  const normalized = normalizeTotpSecret(secret);
  if (!normalized) throw new Error("empty TOTP secret.");
  const key = decodeBase32(normalized);
  const counter = Math.floor(atMs / 1000 / TOTP_PERIOD_SECONDS);
  const message = new Uint8Array(8);
  const view = new DataView(message.buffer);
  view.setBigUint64(0, BigInt(counter));
  const digest = await hmacSha1(key, message);
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  const code = String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
  const elapsed = Math.floor(atMs / 1000) % TOTP_PERIOD_SECONDS;
  return {
    code,
    remainingSeconds: TOTP_PERIOD_SECONDS - elapsed,
    period: TOTP_PERIOD_SECONDS,
  };
}
