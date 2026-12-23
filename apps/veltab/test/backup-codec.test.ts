import { describe, expect, test } from "bun:test";
import { scrypt } from "node:crypto";
import { fpb1BackupCodec } from "../src/local/backup-codec";

function scryptKey(password: string, salt: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(new Uint8Array(key));
    });
  });
}

/**
 * Independent FPB1 writer following the cloud edition's documented
 * layout (WebCrypto AES-GCM, tag split out of the sealed body) —
 * the codec under test must read what this writes and vice versa.
 */
async function cloudStyleEncrypt(plain: Uint8Array, password: string): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    "raw",
    await scryptKey(password, salt),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const tag = sealed.subarray(sealed.length - 16);
  const body = sealed.subarray(0, sealed.length - 16);
  const out = new Uint8Array(4 + 16 + 12 + 16 + body.length);
  out.set(new TextEncoder().encode("FPB1"), 0);
  out.set(salt, 4);
  out.set(iv, 20);
  out.set(tag, 32);
  out.set(body, 48);
  return out;
}

describe("fpb1BackupCodec", () => {
  const plain = new TextEncoder().encode("veltab backup archive bytes");

  test("round-trips with a password and carries the FPB1 header", async () => {
    const sealed = await fpb1BackupCodec.encrypt(plain, "correct horse");
    expect(new TextDecoder().decode(sealed.subarray(0, 4))).toBe("FPB1");
    expect(sealed.length).toBe(48 + plain.length);
    expect(sealed.subarray(48)).not.toEqual(plain);
    const opened = await fpb1BackupCodec.decrypt(sealed, "correct horse");
    expect(opened).toEqual(plain);
  });

  test("decrypts an archive written in the cloud edition's layout", async () => {
    const sealed = await cloudStyleEncrypt(plain, "pw");
    expect(await fpb1BackupCodec.decrypt(sealed, "pw")).toEqual(plain);
    // And the reverse direction: subtle reads the codec's output.
    const ours = await fpb1BackupCodec.encrypt(plain, "pw");
    const salt = ours.subarray(4, 20);
    const iv = ours.subarray(20, 32);
    const tag = ours.subarray(32, 48);
    const body = ours.subarray(48);
    const key = await crypto.subtle.importKey(
      "raw",
      await scryptKey("pw", salt),
      "AES-GCM",
      false,
      ["decrypt"],
    );
    const resealed = new Uint8Array(body.length + tag.length);
    resealed.set(body, 0);
    resealed.set(tag, body.length);
    const opened = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, resealed),
    );
    expect(opened).toEqual(plain);
  });

  test("wrong password fails with an explicit error", async () => {
    const sealed = await fpb1BackupCodec.encrypt(plain, "right");
    await expect(fpb1BackupCodec.decrypt(sealed, "wrong")).rejects.toThrow("wrong backup password");
  });

  test("encrypted archive without a password fails explicitly", async () => {
    const sealed = await fpb1BackupCodec.encrypt(plain, "right");
    await expect(fpb1BackupCodec.decrypt(sealed, "")).rejects.toThrow(
      "backup is encrypted; password required",
    );
  });

  test("plain archives pass through decrypt untouched", async () => {
    expect(await fpb1BackupCodec.decrypt(plain, "")).toEqual(plain);
    expect(await fpb1BackupCodec.decrypt(plain, "ignored")).toEqual(plain);
  });
});
