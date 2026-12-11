// Deterministic sample files for the stego tools. Run: node scripts/gen-samples-stego.mjs
// Uses only fast-png (PNG encoding) and fflate (zlib); everything else is hand-rolled.
import { mkdirSync, writeFileSync } from 'node:fs';
import { zlibSync } from 'fflate';
import { encode } from 'fast-png';

const OUT = new URL('../public/samples/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const write = (name, bytes) => {
  writeFileSync(new URL(name, OUT), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
};

// ---------- helpers ----------

const enc = new TextEncoder();
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
};
const u32be = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u16le = (n) => new Uint8Array([n & 255, (n >> 8) & 255]);
const u32le = (n) => new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);

/** PNG chunk with a correct CRC. */
const chunk = (type, data) => {
  const t = enc.encode(type);
  return concat(u32be(data.length), t, data, u32be(crc32(concat(t, data))));
};

/** Split a PNG file into [type, data] pairs. */
const splitChunks = (png) => {
  const out = [];
  let off = 8;
  while (off < png.length) {
    const len = new DataView(png.buffer, png.byteOffset + off).getUint32(0);
    out.push([
      String.fromCharCode(...png.subarray(off + 4, off + 8)),
      png.subarray(off + 8, off + 8 + len),
    ]);
    off += 12 + len;
  }
  return out;
};
const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** mulberry32: tiny seeded PRNG. */
const prng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// ---------- 5x8 bitmap font (lowercase, digits, { } _ - space) ----------

const FONT = {
  a: ['.....', '.....', '.###.', '....#', '.####', '#...#', '.####', '.....'],
  b: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '####.', '.....'],
  c: ['.....', '.....', '.###.', '#...#', '#....', '#...#', '.###.', '.....'],
  d: ['....#', '....#', '.####', '#...#', '#...#', '#...#', '.####', '.....'],
  e: ['.....', '.....', '.###.', '#...#', '#####', '#....', '.###.', '.....'],
  f: ['..##.', '.#...', '####.', '.#...', '.#...', '.#...', '.#...', '.....'],
  g: ['.....', '.####', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
  h: ['#....', '#....', '####.', '#...#', '#...#', '#...#', '#...#', '.....'],
  i: ['..#..', '.....', '.##..', '..#..', '..#..', '..#..', '.###.', '.....'],
  j: ['...#.', '.....', '..##.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  k: ['#....', '#....', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '.....'],
  l: ['.##..', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.', '.....'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#...#', '#...#', '.....'],
  n: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '#...#', '.....'],
  o: ['.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.', '.....'],
  p: ['.....', '####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  q: ['.....', '.####', '#...#', '#...#', '.####', '....#', '....#', '....#'],
  r: ['.....', '.....', '#.###', '##...', '#....', '#....', '#....', '.....'],
  s: ['.....', '.....', '.####', '#....', '.###.', '....#', '####.', '.....'],
  t: ['.#...', '.#...', '####.', '.#...', '.#...', '.#..#', '..##.', '.....'],
  u: ['.....', '.....', '#...#', '#...#', '#...#', '#..##', '.##.#', '.....'],
  v: ['.....', '.....', '#...#', '#...#', '#...#', '.#.#.', '..#..', '.....'],
  w: ['.....', '.....', '#...#', '#...#', '#.#.#', '#.#.#', '.#.#.', '.....'],
  x: ['.....', '.....', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '.....'],
  y: ['.....', '#...#', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
  z: ['.....', '.....', '#####', '...#.', '..#..', '.#...', '#####', '.....'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.', '.....'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.', '.....'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####', '.....'],
  3: ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.', '.....'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.', '.....'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.', '.....'],
  6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.', '.....'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...', '.....'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.', '.....'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..', '.....'],
  '{': ['..##.', '.#...', '.#...', '#....', '.#...', '.#...', '..##.', '.....'],
  '}': ['.##..', '...#.', '...#.', '....#', '...#.', '...#.', '.##..', '.....'],
  _: ['.....', '.....', '.....', '.....', '.....', '.....', '.....', '#####'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....', '.....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};

/** Set mask[y*w+x] = 1 where the text is lit. */
function drawText(mask, w, text, x0, y0, scale) {
  let cx = x0;
  for (const ch of text) {
    const glyph = FONT[ch];
    if (!glyph) throw new Error(`no glyph for ${ch}`);
    glyph.forEach((row, gy) => {
      [...row].forEach((px, gx) => {
        if (px !== '#') return;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            mask[(y0 + gy * scale + dy) * w + cx + gx * scale + dx] = 1;
          }
        }
      });
    });
    cx += 6 * scale;
  }
}

const encodeRgb = (width, height, data) => encode({ width, height, data, depth: 8, channels: 3 });

// ---------- 1. stego-lsb.png: flag in bit 0 of R,G,B, row-major, MSB first ----------

{
  const W = 96;
  const H = 64;
  const data = new Uint8Array(W * H * 3);
  const rnd = prng(1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      // Soft blue-green gradient with a faint diagonal texture; low bits stay quiet.
      data[o] = (40 + (x * 90) / W + (y * 30) / H) & 0xfc;
      data[o + 1] = (80 + (y * 120) / H) & 0xfc;
      data[o + 2] = (150 + ((x + y) % 24)) & 0xfc;
      // A little noise in bit 0 so the untouched pixels do not look suspiciously clean.
      for (let c = 0; c < 3; c++) data[o + c] |= rnd() < 0.5 ? 1 : 0;
    }
  }
  const message = enc.encode('flag{lsb_hidden_in_pixels}\0');
  let bit = 0;
  for (const byte of message) {
    for (let k = 7; k >= 0; k--, bit++) {
      data[bit] = (data[bit] & 0xfe) | ((byte >> k) & 1);
    }
  }
  write('stego-lsb.png', encodeRgb(W, H, data));
}

// ---------- 2. stego-planes.png: text only in bit 1 of the green channel ----------

{
  const W = 176;
  const H = 40;
  const mask = new Uint8Array(W * H);
  drawText(mask, W, 'flag{bit_planes}', 6, 12, 1);
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      data[o] = (30 + (x * 100) / W) & 0xfc;
      data[o + 1] = (60 + (y * 80) / H) & 0xfc;
      data[o + 2] = (140 + ((x + y) % 16)) & 0xfc;
      data[o + 1] |= mask[y * W + x] << 1;
    }
  }
  write('stego-planes.png', encodeRgb(W, H, data));
}

// ---------- 3. stego-badcrc.png: IHDR height reduced, CRC left alone ----------

{
  const W = 256;
  const H = 64;
  const mask = new Uint8Array(W * H);
  drawText(mask, W, 'flag{bad_crc_height}', 8, 40, 2);
  // Rows below the cropped height only; the top is a plain banner.
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const lit = mask[y * W + x];
      const base = y < 32 ? [24, 64, 112] : [236, 232, 220];
      data[o] = lit ? 200 : base[0];
      data[o + 1] = lit ? 30 : base[1];
      data[o + 2] = lit ? 30 : base[2];
    }
  }
  const png = encodeRgb(W, H, data);
  const out = png.slice();
  // IHDR data starts at offset 16: width(4) height(4). Halve the height, keep the stored CRC.
  new DataView(out.buffer).setUint32(20, 32);
  write('stego-badcrc.png', out);
}

// ---------- 4. stego-text-chunk.png: tEXt + zTXt + iTXt chunks ----------

{
  const W = 32;
  const H = 32;
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      data[o] = x * 8;
      data[o + 1] = y * 8;
      data[o + 2] = 128;
    }
  }
  const base = splitChunks(encodeRgb(W, H, data));
  const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const text = (kw, v) => chunk('tEXt', concat(latin1(kw), new Uint8Array([0]), latin1(v)));
  const ztxt = (kw, v) =>
    chunk(
      'zTXt',
      concat(latin1(kw), new Uint8Array([0, 0]), zlibSync(enc.encode(v), { level: 9 })),
    );
  const itxt = (kw, lang, v) =>
    chunk(
      'iTXt',
      concat(
        enc.encode(kw),
        new Uint8Array([0, 0, 0]),
        latin1(lang),
        new Uint8Array([0, 0]),
        enc.encode(v),
      ),
    );
  const parts = [PNG_SIG];
  for (const [type, d] of base) {
    if (type === 'IDAT') {
      parts.push(
        text('Author', 'Find The Flag samples'),
        text('Comment', 'Nothing to see here... or is there? Check the compressed chunk.'),
        ztxt('Secret', 'flag{png_text_chunks}'),
        itxt('Description', 'en', 'Un message caché dans un chunk iTXt'),
      );
    }
    parts.push(chunk(type, d));
  }
  write('stego-text-chunk.png', concat(...parts));
}

// ---------- 5. stego-trailing.png: a ZIP appended after IEND ----------

{
  const W = 48;
  const H = 32;
  const data = new Uint8Array(W * H * 3);
  const rnd = prng(5);
  for (let i = 0; i < data.length; i += 3) {
    const v = 90 + Math.floor(rnd() * 12);
    data[i] = v;
    data[i + 1] = v + 20;
    data[i + 2] = v + 60;
  }
  const png = encodeRgb(W, H, data);
  // Minimal ZIP (stored, one file "flag.txt") built by hand so it is byte-for-byte reproducible.
  const name = enc.encode('flag.txt');
  const body = enc.encode('flag{appended_after_iend}\n');
  const crc = crc32(body);
  const local = concat(
    new Uint8Array([0x50, 0x4b, 3, 4]),
    u16le(20),
    u16le(0),
    u16le(0),
    u16le(0),
    u16le(0x5821), // version, flags, method, time, date
    u32le(crc),
    u32le(body.length),
    u32le(body.length),
    u16le(name.length),
    u16le(0),
    name,
    body,
  );
  const central = concat(
    new Uint8Array([0x50, 0x4b, 1, 2]),
    u16le(20),
    u16le(20),
    u16le(0),
    u16le(0),
    u16le(0),
    u16le(0x5821),
    u32le(crc),
    u32le(body.length),
    u32le(body.length),
    u16le(name.length),
    u16le(0),
    u16le(0),
    u16le(0),
    u16le(0),
    u32le(0),
    u32le(0),
    name,
  );
  const eocd = concat(
    new Uint8Array([0x50, 0x4b, 5, 6]),
    u16le(0),
    u16le(0),
    u16le(1),
    u16le(1),
    u32le(central.length),
    u32le(local.length),
    u16le(0),
  );
  write('stego-trailing.png', concat(png, local, central, eocd));
}

// ---------- 6. stego-qr.png: QR code for "flag{qr_scanned}" ----------
// Version 1, error correction L, mask chosen by the standard penalty rules. The module matrix is
// hard-coded (no QR library needed); qr.test.ts checks it against a real encoder and decodes the PNG.

const QR_MODULES = [
  '#######.#.....#######',
  '#.....#..#.##.#.....#',
  '#.###.#..##.#.#.###.#',
  '#.###.#...###.#.###.#',
  '#.###.#...##..#.###.#',
  '#.....#.....#.#.....#',
  '#######.#.#.#.#######',
  '........#####........',
  '##.##.#..####.#.....#',
  '.##....####..#.###...',
  '..#...##..#.##...####',
  '##.#.....#.#.#....#.#',
  '.##.#.##..#....###..#',
  '........###..####.##.',
  '#######..#.##.#.###..',
  '#.....#......######.#',
  '#.###.#.#.#....#.#..#',
  '#.###.#.##.#...#..##.',
  '#.###.#..##.#...#..##',
  '#.....#.#.###.#######',
  '#######.#...####.#...',
];

{
  const size = QR_MODULES.length;
  const SCALE = 8;
  const QUIET = 4;
  const side = (size + 2 * QUIET) * SCALE;
  const data = new Uint8Array(side * side).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (QR_MODULES[y][x] !== '#') continue;
      for (let dy = 0; dy < SCALE; dy++) {
        for (let dx = 0; dx < SCALE; dx++) {
          data[((y + QUIET) * SCALE + dy) * side + (x + QUIET) * SCALE + dx] = 0;
        }
      }
    }
  }
  write('stego-qr.png', encode({ width: side, height: side, data, depth: 8, channels: 1 }));
}

// ---------- 6b. stego-qr-plane.png: a decoy QR in view, the real one in blue bit 0 ----------
// Module matrices from src/tools/stego/_qr-encode.ts (qr.test.ts decodes this PNG). The hidden
// code is the whole blue bit-0 plane; the visible one says it is the wrong code.

const QR_HIDDEN = [
  '#######.#.#.#...#.#######',
  '#.....#..######.#.#.....#',
  '#.###.#.###..#.##.#.###.#',
  '#.###.#.###.#####.#.###.#',
  '#.###.#.#..###.##.#.###.#',
  '#.....#...##.##.#.#.....#',
  '#######.#.#.#.#.#.#######',
  '..........#.#...#........',
  '####..#.#.####.###..###.#',
  '#.###..##.#.##..####....#',
  '.##.####.#####..#.#...#..',
  '#.#.....###....#.##.###..',
  '#.#.###.###.#.#.###.#.###',
  '.#..#..#.#.##.#.#####.#..',
  '.#.####....#.#.......#.#.',
  '#.......#..#..###...#....',
  '..##.###.##.#.#.#######..',
  '........#.#...#.#...#.#..',
  '#######..##..##.#.#.#..##',
  '#.....#..###.####...##..#',
  '#.###.#..#...##.######...',
  '#.###.#.#.#......##.##.##',
  '#.###.#.#.#...##.####.##.',
  '#.....#.##.#####.##.###..',
  '#######.####......###..##\n',
];
const QR_DECOY = [
  '#######...#.##..#.#######',
  '#.....#.#.#..####.#.....#',
  '#.###.#.....#.#...#.###.#',
  '#.###.#.###.####..#.###.#',
  '#.###.#..#......#.#.###.#',
  '#.....#.##.##.##..#.....#',
  '#######.#.#.#.#.#.#######',
  '.........###...#.........',
  '#####.####.#.###.#.#.#.#.',
  '#.###.....#.#......#.#.#.',
  '#....##.#.#...##.#..#####',
  '..#....##...#.#..#.....#.',
  '###.#.#.###.##.######.##.',
  '##.#.#..#......##..#.#...',
  '#.#.###...###..###.######',
  '#....#.#####...#...#...#.',
  '#.###.##..##.#.######.#.#',
  '........#...###.#...#####',
  '#######.#....#.##.#.#..##',
  '#.....#...#.#...#...##.#.',
  '#.###.#.#.#.##.##########',
  '#.###.#.#....#.#.####.###',
  '#.###.#.#.###..#...#.#..#',
  '#.....#.##.#..#####..#..#',
  '#######.#.###..#.#...####\n',
];

{
  const SCALE = 5;
  const side = (QR_HIDDEN.length + 8) * SCALE;
  const rand = prng(0x9a11e);
  const rgb = new Uint8Array(side * side * 3);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 3;
      // A soft gradient with noise: a photo-like carrier.
      rgb[i] = Math.min(255, 90 + x / 2 + rand() * 12);
      rgb[i + 1] = Math.min(255, 70 + y / 2 + rand() * 12);
      rgb[i + 2] = Math.min(255, 120 + (x + y) / 4 + rand() * 12);
    }
  }
  const DS = 3;
  const dq = 4;
  for (let y = 0; y < (QR_DECOY.length + 2 * dq) * DS; y++) {
    for (let x = 0; x < (QR_DECOY.length + 2 * dq) * DS; x++) {
      const dark = QR_DECOY[Math.floor(y / DS) - dq]?.[Math.floor(x / DS) - dq] === '#';
      rgb.fill(dark ? 0 : 255, (y * side + x) * 3, (y * side + x) * 3 + 3);
    }
  }
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const dark = QR_HIDDEN[Math.floor(y / SCALE) - 4]?.[Math.floor(x / SCALE) - 4] === '#';
      const i = (y * side + x) * 3 + 2;
      rgb[i] = (rgb[i] & 0xfe) | (dark ? 0 : 1);
    }
  }
  write(
    'stego-qr-plane.png',
    encode({ width: side, height: side, data: rgb, depth: 8, channels: 3 }),
  );
}

// ---------- 7. stego-exif.jpg: tiny JPEG with EXIF (text, GPS, thumbnail) ----------

/** Baseline grayscale JPEG made of flat 8x8 blocks (custom Huffman tables, no DCT needed). */
function tinyJpeg(widthBlocks, heightBlocks, levels) {
  const w = widthBlocks * 8;
  const h = heightBlocks * 8;
  const seg = (marker, payload) =>
    concat(new Uint8Array([0xff, marker]), u16be(payload.length + 2), payload);
  const dqt = seg(0xdb, concat(new Uint8Array([0]), new Uint8Array(64).fill(1)));
  const sof = seg(0xc0, new Uint8Array([8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]));
  // Standard luminance DC table (categories 0..11); AC table has only the end-of-block symbol.
  const dcCounts = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const dht = concat(
    seg(
      0xc4,
      concat(
        new Uint8Array([0x00]),
        new Uint8Array(dcCounts),
        new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
      ),
    ),
    seg(
      0xc4,
      concat(
        new Uint8Array([0x10]),
        new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        new Uint8Array([0]),
      ),
    ),
  );
  // Canonical DC codes.
  const dcCodes = [];
  let code = 0;
  let sym = 0;
  for (let len = 1; len <= 16; len++) {
    for (let k = 0; k < dcCounts[len - 1]; k++) dcCodes[sym++] = { code: code++, len };
    code <<= 1;
  }
  const bits = [];
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  let prev = 0;
  for (const level of levels) {
    const dc = Math.round((level - 128) * 8);
    const diff = dc - prev;
    prev = dc;
    const cat = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
    push(dcCodes[cat].code, dcCodes[cat].len);
    if (cat) push(diff >= 0 ? diff : diff + (1 << cat) - 1, cat);
    push(0, 1); // AC end-of-block, code "0"
  }
  while (bits.length % 8) bits.push(1);
  const scan = [];
  for (let i = 0; i < bits.length; i += 8) {
    const b = parseInt(bits.slice(i, i + 8).join(''), 2);
    scan.push(b);
    if (b === 0xff) scan.push(0);
  }
  const sos = seg(0xda, new Uint8Array([1, 1, 0x00, 0, 63, 0]));
  return concat(
    new Uint8Array([0xff, 0xd8]),
    dqt,
    sof,
    dht,
    sos,
    new Uint8Array(scan),
    new Uint8Array([0xff, 0xd9]),
  );
}
function u16be(n) {
  return new Uint8Array([(n >> 8) & 255, n & 255]);
}

/** Little-endian TIFF with IFD0, Exif IFD, GPS IFD and IFD1 (JPEG thumbnail). */
function buildTiff(thumbnail) {
  const ascii = (s) => concat(enc.encode(s), new Uint8Array([0]));
  const rational = (...pairs) => concat(...pairs.flatMap(([n, d]) => [u32le(n), u32le(d)]));
  // entry: [tag, type, count, bytes] or [tag, 4, 1, {ptr: name}]
  const ifd0 = [
    [0x010e, 2, ascii('flag{exif}')],
    [0x010f, 2, ascii('FindTheFlag Labs')],
    [0x0110, 2, ascii('CTF-1000')],
    [0x0112, 3, u16le(1)],
    [0x0131, 2, ascii('stego-sample 1.0')],
    [0x0132, 2, ascii('2024:03:15 10:30:00')],
    [0x013b, 2, ascii('ctf-author')],
    [0x8298, 2, ascii('Public domain')],
    [0x8769, 4, { ptr: 'exif' }],
    [0x8825, 4, { ptr: 'gps' }],
  ];
  const exif = [
    [0x829a, 5, rational([1, 250])],
    [0x829d, 5, rational([28, 10])],
    [0x8827, 3, u16le(200)],
    [0x9003, 2, ascii('2024:03:15 10:29:41')],
    [
      0x9286,
      7,
      concat(enc.encode('ASCII\0\0\0'), enc.encode('The real message is in the description.')),
    ],
    [0xa002, 4, u32le(16)],
    [0xa003, 4, u32le(16)],
  ];
  const gps = [
    [0x0001, 2, ascii('N')],
    [0x0002, 5, rational([48, 1], [51, 1], [3024, 100])],
    [0x0003, 2, ascii('E')],
    [0x0004, 5, rational([2, 1], [17, 1], [4020, 100])],
    [0x0005, 1, new Uint8Array([0])],
    [0x0006, 5, rational([330, 10])],
  ];
  const ifd1 = [
    [0x0103, 3, u16le(6)],
    [0x0201, 4, { ptr: 'thumb' }],
    [0x0202, 4, u32le(thumbnail.length)],
  ];
  const ifds = { ifd0, ifd1, exif, gps };
  const order = ['ifd0', 'ifd1', 'exif', 'gps'];
  const offsets = {};
  let pos = 8;
  for (const name of order) {
    offsets[name] = pos;
    pos += 2 + 12 * ifds[name].length + 4;
  }
  const area = [];
  let areaPos = pos;
  const alloc = (bytes) => {
    const at = areaPos;
    area.push(bytes);
    areaPos += bytes.length + (bytes.length % 2);
    if (bytes.length % 2) area.push(new Uint8Array(1));
    return at;
  };
  const body = [];
  for (const name of order) {
    const entries = ifds[name];
    const parts = [u16le(entries.length)];
    for (const [tag, type, value] of entries) {
      let count;
      let bytes;
      if (!(value instanceof Uint8Array)) {
        count = 1;
        bytes = u32le(value.ptr === 'thumb' ? 0 : offsets[value.ptr]);
      } else {
        const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 }[type];
        count = value.length / size;
        bytes = value;
      }
      const inline =
        bytes.length <= 4 ? concat(bytes, new Uint8Array(4 - bytes.length)) : u32le(alloc(bytes));
      parts.push(u16le(tag), u16le(type), u32le(count), inline);
    }
    parts.push(u32le(name === 'ifd0' ? offsets.ifd1 : 0));
    body.push(concat(...parts));
  }
  const thumbAt = areaPos;
  const tiff = concat(enc.encode('II'), u16le(42), u32le(8), ...body, ...area, thumbnail);
  // Patch the thumbnail offset now that the data area size is known.
  const dv = new DataView(tiff.buffer);
  const ifd1At = offsets.ifd1;
  for (let k = 0; k < ifd1.length; k++) {
    const entryAt = ifd1At + 2 + k * 12;
    if (dv.getUint16(entryAt, true) === 0x0201) dv.setUint32(entryAt + 8, thumbAt, true);
  }
  return tiff;
}

{
  const thumbnail = tinyJpeg(1, 1, [64]);
  const tiff = buildTiff(thumbnail);
  const exifPayload = concat(enc.encode('Exif\0\0'), tiff);
  const app1 = concat(new Uint8Array([0xff, 0xe1]), u16be(exifPayload.length + 2), exifPayload);
  const comment = enc.encode('Created by gen-samples-stego.mjs');
  const com = concat(new Uint8Array([0xff, 0xfe]), u16be(comment.length + 2), comment);
  const main = tinyJpeg(2, 2, [60, 120, 180, 240]);
  // SOI, APP1(EXIF), COM, then the rest of the baseline JPEG.
  write('stego-exif.jpg', concat(main.subarray(0, 2), app1, com, main.subarray(2)));
}

// ---------- stego-pvd.png: Wu & Tsai PVD, serpentine, grey, overflow test, MSB first ----------
// Mirrors src/tools/stego/_pvd.ts exactly so the PVD tool round-trips it in auto mode.
{
  const WU_TSAI = [
    { lo: 0, hi: 7, bits: 3 },
    { lo: 8, hi: 15, bits: 3 },
    { lo: 16, hi: 31, bits: 4 },
    { lo: 32, hi: 63, bits: 5 },
    { lo: 64, hi: 127, bits: 6 },
    { lo: 128, hi: 255, bits: 7 },
  ];
  const rangeOf = (d) => WU_TSAI.find((r) => d >= r.lo && d <= r.hi) ?? WU_TSAI[WU_TSAI.length - 1];
  const adjust = (p1, p2, dNew) => {
    const m = dNew - Math.abs(p2 - p1);
    const hi = Math.ceil(m / 2);
    const lo = Math.floor(m / 2);
    return p1 <= p2 ? [p1 - hi, p2 + lo] : [p1 + hi, p2 - lo];
  };
  const usable = (p1, p2, r) => {
    const [a, b] = adjust(p1, p2, r.hi);
    return a >= 0 && a <= 255 && b >= 0 && b <= 255;
  };

  // Narrow on purpose: the message spills across many rows, so the odd rows are read
  // right-to-left and a plain row-by-row walk no longer recovers it — the serpentine trap.
  const W = 24;
  const H = 90;
  const gray = new Uint8Array(W * H); // one grey value per pixel
  const rnd = prng(7);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Smooth mid-range gradient (stays well inside 0..255, so no fall-off skips near the start).
      let v = 90 + (x * 50) / W + (y * 40) / H + (rnd() < 0.5 ? 1 : 0);
      gray[y * W + x] = Math.max(60, Math.min(190, Math.round(v)));
    }
  }

  // Serpentine visiting order (odd rows right-to-left), like sequence(W,H,'serpentine').
  const seq = [];
  for (let y = 0; y < H; y++) {
    if (y % 2 === 0) for (let x = 0; x < W; x++) seq.push(y * W + x);
    else for (let x = W - 1; x >= 0; x--) seq.push(y * W + x);
  }

  // Message bits, MSB first: "<len>:FTF{pvd_serpentine}".
  const body = 'FTF{pvd_serpentine}';
  const message = enc.encode(`${body.length}:${body}`);
  const bits = [];
  for (const byte of message) for (let k = 7; k >= 0; k--) bits.push((byte >> k) & 1);

  let bitPos = 0;
  const n = seq.length - (seq.length % 2);
  for (let i = 0; i < n && bitPos < bits.length; i += 2) {
    const i1 = seq[i];
    const i2 = seq[i + 1];
    const p1 = gray[i1];
    const p2 = gray[i2];
    const d = Math.abs(p2 - p1);
    const r = rangeOf(d);
    if (!usable(p1, p2, r)) continue;
    let value = 0;
    let got = 0;
    while (got < r.bits && bitPos < bits.length) {
      value = (value << 1) | bits[bitPos++];
      got++;
    }
    if (got < r.bits) value <<= r.bits - got;
    const [a, b] = adjust(p1, p2, r.lo + value);
    gray[i1] = a;
    gray[i2] = b;
  }
  if (bitPos < bits.length) throw new Error('PVD sample: message did not fit');

  const data = new Uint8Array(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    data[p * 3] = gray[p];
    data[p * 3 + 1] = gray[p];
    data[p * 3 + 2] = gray[p];
  }
  write('stego-pvd.png', encodeRgb(W, H, data));
}

// ---------- stego-pit.png: Pixel Indicator Technique (Gutub), indicator G, body on row 1 ----------
// Mirrors src/tools/stego/_pit.ts: the indicator channel is G; its two low bits pick where the pixel
// hides 2 bits per channel (00 nothing, 01 red, 10 blue, 11 blue then red). An 8-byte big-endian
// length sits in row 0 and the body starts on ROW 1, not right after the header: the trap.
{
  const W = 64;
  const H = 40;
  const IND = 1; // green
  const TABLE = { 0: [], 1: [0], 2: [2], 3: [2, 0] }; // code -> channels, in reading order
  const PATTERN = [3, 1, 2, 3, 0, 2, 1]; // the code of the k-th pixel of a stage
  const BPC = 2;
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      data[o] = 40 + Math.round((x * 90) / W + (y * 50) / H);
      data[o + 1] = 120 + Math.round((y * 80) / H + (x * 30) / W);
      data[o + 2] = 200 - Math.round((x * 60) / W + (y * 30) / H);
    }
  }
  // Place `payload` (MSB first) from pixel `first`; return the pixel after the last one used.
  const place = (payload, first) => {
    const nBits = payload.length * 8;
    const bitAt = (i) => (i >= nBits ? 0 : (payload[i >> 3] >> (7 - (i & 7))) & 1);
    let pos = 0;
    let p = first;
    while (pos < nBits) {
      if (p >= W * H) throw new Error('PIT sample: message did not fit');
      const code = PATTERN[(p - first) % PATTERN.length];
      data[p * 3 + IND] = (data[p * 3 + IND] & ~3) | code;
      for (const c of TABLE[code]) {
        if (pos >= nBits) break;
        let v = 0;
        for (let i = 0; i < BPC; i++) v |= bitAt(pos + i) << (BPC - 1 - i);
        pos += BPC;
        data[p * 3 + c] = (data[p * 3 + c] & ~((1 << BPC) - 1)) | v;
      }
      p++;
    }
    return p;
  };
  const message = enc.encode('FTF{pit_indicator}');
  const header = new Uint8Array(8); // big-endian length
  new DataView(header.buffer).setBigUint64(0, BigInt(message.length));
  const headerEnd = place(header, 0);
  if (headerEnd > W) throw new Error('PIT sample: the header must end inside row 0');
  place(message, W); // body on row 1
  write('stego-pit.png', encodeRgb(W, H, data));
}

// ---------- stego-lsb-zone.png: flag on row 0 only, every other pixel, bit 0 of R,G,B ----------

{
  const W = 108;
  const H = 48;
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      // Smooth gradient with a quiet bit 0, so only the carrier row stands out.
      data[o] = (30 + (x * 120) / W + (y * 40) / H) & 0xfe;
      data[o + 1] = (90 + (y * 100) / H + (x * 20) / W) & 0xfe;
      data[o + 2] = (160 - (x * 60) / W + (y * 20) / H) & 0xfe;
    }
  }
  // MSB first, even pixels of row 0 only (x = 0, 2, 4 ...), R then G then B.
  const message = enc.encode('FTF{lsb_row0_step2}\0');
  let bit = 0;
  for (let x = 0; x < W && bit < message.length * 8; x += 2) {
    for (let c = 0; c < 3 && bit < message.length * 8; c++, bit++) {
      const v = (message[bit >> 3] >> (7 - (bit & 7))) & 1;
      const o = x * 3 + c;
      data[o] = (data[o] & 0xfe) | v;
    }
  }
  if (bit < message.length * 8) throw new Error('LSB zone sample: message did not fit');
  write('stego-lsb-zone.png', encodeRgb(W, H, data));
}

// ---------- stego-clean.png: control for the steganalysis tool, nothing hidden ----------
// A smoothed random cover (neighbouring pixels correlate like a photo) whose bit 0 is just the rounding
// of the blur and carries no message: the clean baseline the chi-square, RS and coherence signals must not flag.

{
  const W = 160;
  const H = 120;
  const rnd = prng(77);
  const base = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) base[i] = Math.floor(rnd() * 256);
  const data = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < H && xx >= 0 && xx < W) {
            sum += base[yy * W + xx];
            count++;
          }
        }
      }
      const v = Math.round(sum / count);
      const o = (y * W + x) * 3;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
    }
  }
  write('stego-clean.png', encodeRgb(W, H, data));
}
