import { inflateRawSync, constants as zlibConstants } from "node:zlib";
import { parsePngDpi } from "@/lib/drip/png-dimensions";

/**
 * Inspect the PNG parts inside a remote zip WITHOUT downloading it:
 * ranged reads of the central directory (tail) plus the first ~96KB of
 * each entry, partially inflated just far enough to parse the PNG
 * header (IHDR + pHYs). Works on the multi-part combine zips in R2.
 */

export interface ZipPngEntry {
  name: string;
  widthPx: number;
  heightPx: number;
  dpi: number | null;
}

async function fetchRange(url: string, start: number, end: number): Promise<Buffer> {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!res.ok && res.status !== 206) throw new Error(`range fetch ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function contentLength(url: string): Promise<number> {
  const head = await fetch(url, { method: "HEAD" });
  const len = Number(head.headers.get("content-length"));
  if (head.ok && len > 0) return len;
  const probe = await fetch(url, { headers: { Range: "bytes=0-0" } });
  const range = probe.headers.get("content-range");
  const m = range?.match(/\/(\d+)$/);
  if (!m) throw new Error("cannot determine zip size");
  return Number(m[1]);
}

/** Read a ZIP64 extra field (id 0x0001) for the 0xFFFFFFFF placeholders. */
function readZip64Extra(
  extra: Buffer,
  needs: { uncompressed: boolean; compressed: boolean; offset: boolean },
  base: { uncompressed: number; compressed: number; offset: number }
) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = extra.readUInt16LE(p);
    const size = extra.readUInt16LE(p + 2);
    if (id === 0x0001) {
      let q = p + 4;
      if (needs.uncompressed) { base.uncompressed = Number(extra.readBigUInt64LE(q)); q += 8; }
      if (needs.compressed) { base.compressed = Number(extra.readBigUInt64LE(q)); q += 8; }
      if (needs.offset) { base.offset = Number(extra.readBigUInt64LE(q)); q += 8; }
      return;
    }
    p += 4 + size;
  }
}

export async function inspectZipPngs(url: string): Promise<ZipPngEntry[]> {
  const len = await contentLength(url);
  const tailSize = Math.min(len, 66_000);
  const tail = await fetchRange(url, len - tailSize, len - 1);

  // End of central directory
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("EOCD not found");
  let cdCount = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  // ZIP64 (archiver emits it for large archives)
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdCount === 0xffff) {
    const locAt = eocd - 20;
    if (locAt < 0 || tail.readUInt32LE(locAt) !== 0x07064b50) throw new Error("ZIP64 locator missing");
    const z64At = Number(tail.readBigUInt64LE(locAt + 8));
    const z64 = await fetchRange(url, z64At, z64At + 55);
    if (z64.readUInt32LE(0) !== 0x06064b50) throw new Error("ZIP64 EOCD missing");
    cdCount = Number(z64.readBigUInt64LE(32));
    cdSize = Number(z64.readBigUInt64LE(40));
    cdOffset = Number(z64.readBigUInt64LE(48));
  }

  const cd = await fetchRange(url, cdOffset, cdOffset + cdSize - 1);
  const entries: { name: string; localOffset: number; compressed: number; method: number }[] = [];
  let p = 0;
  for (let n = 0; n < cdCount && p + 46 <= cd.length; n++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) break;
    const method = cd.readUInt16LE(p + 10);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const vals = {
      compressed: cd.readUInt32LE(p + 20),
      uncompressed: cd.readUInt32LE(p + 24),
      offset: cd.readUInt32LE(p + 42),
    };
    const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
    const needs = {
      uncompressed: vals.uncompressed === 0xffffffff,
      compressed: vals.compressed === 0xffffffff,
      offset: vals.offset === 0xffffffff,
    };
    if (needs.uncompressed || needs.compressed || needs.offset) {
      readZip64Extra(cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen), needs, vals);
    }
    entries.push({ name, localOffset: vals.offset, compressed: vals.compressed, method });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const out: ZipPngEntry[] = [];
  for (const e of entries) {
    if (!e.name.toLowerCase().endsWith(".png")) continue;
    const want = Math.min(e.compressed + 4096, 96_000);
    const head = await fetchRange(url, e.localOffset, e.localOffset + want - 1);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`local header missing for ${e.name}`);
    const nameLen = head.readUInt16LE(26);
    const extraLen = head.readUInt16LE(28);
    const dataStart = 30 + nameLen + extraLen;
    const raw = head.subarray(dataStart);
    const pngHead =
      e.method === 0
        ? raw
        : inflateRawSync(raw, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    if (pngHead.length < 24 || pngHead.readUInt32BE(0) !== 0x89504e47) {
      throw new Error(`entry ${e.name} is not a PNG`);
    }
    out.push({
      name: e.name,
      widthPx: pngHead.readUInt32BE(16),
      heightPx: pngHead.readUInt32BE(20),
      dpi: parsePngDpi(pngHead),
    });
  }
  return out;
}
