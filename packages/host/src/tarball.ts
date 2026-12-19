/**
 * Minimal ustar tar read/write with gzip via the Web standard
 * CompressionStream — no dependencies, works on Node 24, Bun, and
 * workerd. Enough for the profile-data and backup archives; not a
 * general-purpose tar. Only regular files and directories are
 * produced; readers tolerate what they must.
 */

const BLOCK = 512;

interface TarEntry {
  name: string;
  data: Uint8Array;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0") + "\0";
}

function writeString(block: Uint8Array, offset: number, value: string, length: number): void {
  const encoded = new TextEncoder().encode(value);
  block.set(encoded.subarray(0, length), offset);
}

function readString(block: Uint8Array, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return new TextDecoder().decode(slice.subarray(0, end === -1 ? length : end));
}

function checksum(block: Uint8Array): number {
  let sum = 0;
  for (const byte of block) sum += byte;
  return sum;
}

/** Serialize entries into an uncompressed tar archive. */
export function writeTar(entries: TarEntry[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const entry of entries) {
    if (new TextEncoder().encode(entry.name).length > 100) {
      throw new Error(`tar entry name too long: ${entry.name}`);
    }
    const header = new Uint8Array(BLOCK);
    writeString(header, 0, entry.name, 100);
    writeString(header, 124, octal(entry.data.length, 12).slice(0, 11), 12);
    writeString(header, 136, octal(0o600, 8).slice(0, 7), 8); // mode
    writeString(header, 148, "        ", 8); // checksum placeholder
    header[156] = 0x30; // "0" = regular file
    writeString(header, 257, "ustar\0", 6);
    writeString(header, 263, "00", 2);
    writeString(header, 148, octal(checksum(header), 8).slice(0, 7), 8);
    blocks.push(header, pad(entry.data));
  }
  blocks.push(new Uint8Array(BLOCK * 2)); // end-of-archive
  const total = blocks.reduce((sum, block) => sum + block.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const block of blocks) {
    out.set(block, offset);
    offset += block.length;
  }
  return out;
}

function pad(data: Uint8Array): Uint8Array {
  const remainder = data.length % BLOCK;
  if (remainder === 0) return data;
  const padded = new Uint8Array(data.length + (BLOCK - remainder));
  padded.set(data);
  return padded;
}

/** Parse an uncompressed tar archive into entries (regular files only). */
export function readTar(archive: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  while (offset + BLOCK <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const stored = parseInt(readString(header, 148, 8).trim() || "0", 8);
    if (stored) {
      // The checksum sums the header with the checksum field itself
      // taken as eight spaces (ustar convention).
      let computed = 0;
      for (let i = 0; i < BLOCK; i++) {
        computed += i >= 148 && i < 156 ? 0x20 : header[i]!;
      }
      if (stored !== computed) {
        throw new Error(`invalid tar checksum at offset ${offset}`);
      }
    }
    let name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(readString(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] ?? 0x30);
    offset += BLOCK;
    if (type === "0" || type === "\0") {
      entries.push({ name, data: archive.slice(offset, offset + size) });
    }
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

/** gzip bytes via CompressionStream (web standard). */
export async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(
    new CompressionStream("gzip"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** gunzip bytes via DecompressionStream (web standard). */
export async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as unknown as ArrayBuffer]).stream().pipeThrough(
    new DecompressionStream("gzip"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Convenience: tar + gzip. */
export async function tarGz(entries: TarEntry[]): Promise<Uint8Array> {
  return gzip(writeTar(entries));
}

/** Convenience: gunzip + read entries (accepts plain tar too). */
export async function untarGz(archive: Uint8Array): Promise<TarEntry[]> {
  const isGzip = archive[0] === 0x1f && archive[1] === 0x8b;
  return readTar(isGzip ? await gunzip(archive) : archive);
}

export type { TarEntry };
