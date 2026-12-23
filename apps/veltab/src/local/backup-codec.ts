/**
 * FPB1 backup encryption codec, byte-compatible with the cloud
 * edition's backup format: scrypt (N=16384, r=8, p=1, 32-byte key)
 * + AES-256-GCM, laid out as
 * FPB1 | salt(16) | iv(12) | tag(16) | ciphertext.
 * Archives move between editions, so the format must not drift.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";

const MAGIC = "FPB1";
const HEADER_BYTES = 4 + 16 + 12 + 16;

function scryptKey(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export const fpb1BackupCodec = {
  async encrypt(plain: Uint8Array, password: string): Promise<Uint8Array> {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = await scryptKey(password, salt);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return new Uint8Array(Buffer.concat([Buffer.from(MAGIC, "utf8"), salt, iv, tag, body]));
  },

  async decrypt(data: Uint8Array, password: string): Promise<Uint8Array> {
    const magic = Buffer.from(data.subarray(0, 4)).toString("utf8");
    if (data.length < HEADER_BYTES || magic !== MAGIC) return data;
    if (!password) throw new Error("backup is encrypted; password required");
    const salt = data.subarray(4, 20);
    const iv = data.subarray(20, 32);
    const tag = data.subarray(32, 48);
    const body = data.subarray(48);
    const key = await scryptKey(password, Buffer.from(salt));
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv));
    decipher.setAuthTag(Buffer.from(tag));
    try {
      return new Uint8Array(Buffer.concat([decipher.update(Buffer.from(body)), decipher.final()]));
    } catch {
      throw new Error("wrong backup password");
    }
  },
};
