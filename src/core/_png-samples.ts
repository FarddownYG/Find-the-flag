import { Unzlib } from 'fflate';
import { concatBytes, u32be } from '../lib/bytes';

/** One sample per channel per pixel, whatever the bit depth, in the PNG's own range (0..2^depth-1). */
export interface PngSamples {
  width: number;
  height: number;
  depth: number;
  channels: number;
  samples: Uint8Array | Uint16Array;
  /** Colour type 3: [r, g, b, a] per index. */
  palette?: number[][];
  /** Colour types 0 and 2: the one colour the tRNS chunk makes transparent, raw samples. */
  transparency?: number[];
}

const MAX_PIXELS = 100_000_000;
const CHANNELS: Partial<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Partial<Record<number, number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
/** Adam7: x0, y0, x step, y step of each pass. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** True for a PNG fast-png misreads: Adam7 with several pixels per byte (1, 2 or 4 bits). */
export const isPackedInterlaced = (b: Uint8Array): boolean => b[28] === 1 && b[24]! < 8;

/** Everything the zlib stream gives before it ends or breaks. */
function inflatePrefix(parts: Uint8Array[]): Uint8Array {
  const out: Uint8Array[] = [];
  const z = new Unzlib((chunk) => {
    out.push(chunk.slice());
  });
  let broken = false;
  for (const p of parts) {
    // Small steps: the inflater drops the output of the step that fails.
    for (let i = 0; i < p.length && !broken; i += 4096) {
      try {
        z.push(p.subarray(i, i + 4096), false);
      } catch {
        broken = true;
      }
    }
  }
  return concatBytes(...out);
}

/** Undo one row's filter in place. False when the filter type does not exist. */
function unfilter(type: number, row: Uint8Array, up: Uint8Array, bpp: number): boolean {
  if (type > 4) return false;
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? row[i - bpp]! : 0;
    const b = up[i]!;
    let p = 0;
    if (type === 1) p = a;
    else if (type === 2) p = b;
    else if (type === 3) p = (a + b) >> 1;
    else if (type === 4) {
      const c = i >= bpp ? up[i - bpp]! : 0;
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    row[i] = (row[i]! + p) & 0xff;
  }
  return true;
}

/**
 * Read a PNG the way browsers do: only IHDR, PLTE, tRNS and IDAT matter, a damaged ancillary chunk
 * or a missing IEND is ignored, and rows the data does not reach stay at 0. Null when the header
 * makes no sense, no row can be read, or a row has an impossible filter (wrong width: showing
 * garbage would be worse than an error).
 */
export function readPngSamples(b: Uint8Array): PngSamples | null {
  let ihdr: Uint8Array | null = null;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= b.length;) {
    const len = u32be(b, at);
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    const data = b.subarray(at + 8, Math.min(b.length, at + 8 + len));
    if (type === 'IHDR') ihdr ??= data;
    else if (type === 'PLTE') plte ??= data;
    else if (type === 'tRNS') trns ??= data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!ihdr || ihdr.length < 13 || !idat.length) return null;
  const width = u32be(ihdr, 0);
  const height = u32be(ihdr, 4);
  const depth = ihdr[8]!;
  const color = ihdr[9]!;
  const channels = CHANNELS[color];
  if (!channels || !DEPTHS[color]!.includes(depth) || ihdr[12]! > 1) return null;
  if (!width || !height || width * height > MAX_PIXELS || (color === 3 && !plte)) return null;

  const raw = inflatePrefix(idat);
  const samples =
    depth === 16
      ? new Uint16Array(width * height * channels)
      : new Uint8Array(width * height * channels);
  const bpp = Math.max(1, (channels * depth) >> 3);
  const mask = (1 << depth) - 1;
  let pos = 0;
  let rows = 0;
  passes: for (const [x0, y0, dx, dy] of ihdr[12] ? ADAM7 : ([[0, 0, 1, 1]] as const)) {
    const pw = Math.ceil((width - x0) / dx);
    const ph = Math.ceil((height - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const rowBytes = Math.ceil((pw * channels * depth) / 8);
    let up = new Uint8Array(rowBytes);
    for (let y = 0; y < ph; y++) {
      if (pos + 1 + rowBytes > raw.length) break passes;
      const row = raw.slice(pos + 1, pos + 1 + rowBytes);
      if (!unfilter(raw[pos]!, row, up, bpp)) return null;
      pos += 1 + rowBytes;
      up = row;
      rows++;
      for (let x = 0; x < pw; x++) {
        const o = ((y0 + y * dy) * width + x0 + x * dx) * channels;
        for (let c = 0; c < channels; c++) {
          const i = x * channels + c;
          if (depth === 8) samples[o + c] = row[i]!;
          else if (depth === 16) samples[o + c] = (row[2 * i]! << 8) | row[2 * i + 1]!;
          else {
            const bit = i * depth;
            samples[o + c] = (row[bit >> 3]! >> (8 - depth - (bit & 7))) & mask;
          }
        }
      }
    }
  }
  if (!rows) return null;

  const out: PngSamples = { width, height, depth, channels, samples };
  if (color === 3 && plte) {
    out.palette = [];
    for (let i = 0; i + 2 < plte.length; i += 3) {
      out.palette.push([plte[i]!, plte[i + 1]!, plte[i + 2]!, trns?.[i / 3] ?? 255]);
    }
  } else if (trns && (color === 0 || color === 2) && trns.length >= channels * 2) {
    out.transparency = [];
    for (let c = 0; c < channels; c++) {
      out.transparency.push((trns[2 * c]! << 8) | trns[2 * c + 1]!);
    }
  }
  return out;
}
