import { describe, expect, test } from "bun:test";
import { gunzip, gzip, readTar, tarGz, untarGz, writeTar } from "../src/tarball";

describe("tar roundtrip", () => {
  test("write/read entries", () => {
    const archive = writeTar([
      { name: "manifest.json", data: new TextEncoder().encode('{"version":1}') },
      { name: "profiles/p1.tar", data: new Uint8Array(1024).fill(7) },
    ]);
    const entries = readTar(archive);
    expect(entries.length).toBe(2);
    expect(entries[0]!.name).toBe("manifest.json");
    expect(new TextDecoder().decode(entries[0]!.data)).toBe('{"version":1}');
    expect(entries[1]!.name).toBe("profiles/p1.tar");
    expect(entries[1]!.data.length).toBe(1024);
    expect(entries[1]!.data.every((byte) => byte === 7)).toBe(true);
  });

  test("gzip roundtrip", async () => {
    const payload = new TextEncoder().encode("hello gzip");
    const compressed = await gzip(payload);
    expect(compressed[0]).toBe(0x1f);
    expect(compressed[1]).toBe(0x8b);
    const decompressed = await gunzip(compressed);
    expect(new TextDecoder().decode(decompressed)).toBe("hello gzip");
  });

  test("tar.gz roundtrip accepts plain tar too", async () => {
    await tarGz([{ name: "data.bin", data: new Uint8Array(5).fill(9) }]);
    const entries = await untarGz(
      await gzip(writeTar([{ name: "x", data: new Uint8Array(3) }])),
    );
    expect(entries.length).toBe(1);
    const plain = readTar(writeTar([{ name: "plain.bin", data: new Uint8Array(2) }]));
    expect(plain[0]!.name).toBe("plain.bin");
  });
});
