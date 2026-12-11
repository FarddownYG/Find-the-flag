/**
 * Solver for "letter + digit" positional codes: each block of k uppercase letters and k digits
 * (e.g. `HM25`) carries k bytes, one per letter, as (letter index) × 10 + (its digit). The
 * layout of the block (LLDD, LDLD, DLLD…), whether A counts as 0 or 1 and which digit goes
 * with which letter are unknown, so every variant is tried and the outputs are ranked by what
 * they look like (a file signature, a flag, markup, English text) or by a plaintext the user
 * expects. Pure functions: text in, ranked readings out.
 */
import { latin1Decode } from '../../lib/bytes';
import { plaintextScore } from '../../lib/english';
import { FLAG_RE, strongSignature } from '../stego/_lsb-classify';
import type { Signature } from '../../lib/signatures';

export interface Scheme {
  /** 'L' = a letter, 'D' = a digit, e.g. 'LLDD'. */
  shape: string;
  /** Value of the letter A: 0 or 1. */
  base: 0 | 1;
  /** pairing[i] = which digit (in reading order) goes with letter i. */
  pairing: number[];
}

export interface Reading {
  scheme: Scheme;
  /** Blocks of this shape found in the text. */
  blocks: number;
  /** Values over 255 in the sample (the scheme cannot be right when > 0). */
  overflow: number;
  score: number;
  /** What the sample looks like. */
  looks: 'file' | 'flag' | 'expected' | 'markup' | 'text' | 'noise';
  sig?: Signature;
  preview: string;
}

/** Blocks decoded for ranking; the winner is then decoded in full. */
const SAMPLE_BLOCKS = 1024;
const MAX_K = 3;
const MARKUP = /^\s*(<!doctype|<html|<\?xml|<svg|<body|<div|<p>|<table|\{\s*")/i;

const isUpper = (c: number) => c >= 65 && c <= 90;
const isDigit = (c: number) => c >= 48 && c <= 57;

/** Every arrangement of k letters and k digits, k = 1..3 (LD, DL, LLDD, LDLD…). */
export function allShapes(): string[] {
  const out: string[] = [];
  for (let k = 1; k <= MAX_K; k++) {
    const n = 2 * k;
    for (let mask = 0; mask < 1 << n; mask++) {
      let s = '';
      let letters = 0;
      for (let i = n - 1; i >= 0; i--) {
        const l = (mask >> i) & 1;
        letters += l;
        s += l ? 'L' : 'D';
      }
      if (letters === k) out.push(s);
    }
  }
  return out;
}

function permutations(k: number): number[][] {
  if (k === 1) return [[0]];
  const out: number[][] = [];
  for (const p of permutations(k - 1)) {
    for (let i = 0; i <= p.length; i++) out.push([...p.slice(0, i), k - 1, ...p.slice(i)]);
  }
  return out;
}

/** The shape of one block as an 'L'/'D' string, or null if a character is neither. */
function shapeOf(s: string, from: number, w: number): string | null {
  let out = '';
  for (let i = from; i < from + w; i++) {
    const c = s.charCodeAt(i);
    if (isUpper(c)) out += 'L';
    else if (isDigit(c)) out += 'D';
    else return null;
  }
  return out;
}

/** Does `s` consist only of blocks of `shape`? */
function conforms(s: string, shape: string): boolean {
  const w = shape.length;
  if (!s.length || s.length % w) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (shape[i % w] === 'L' ? !isUpper(c) : !isDigit(c)) return false;
  }
  return true;
}

/**
 * Group the text's alphanumeric runs by block shape: a run counts for a shape when it is made
 * of whole blocks of it (`HM25` for LLDD; a div id of 1 000 chars of LLDD blocks too). Returns
 * shape → the conforming runs joined, in document order.
 */
export function collectStreams(text: string): Map<string, string> {
  const parts = new Map<string, string[]>();
  const re = /[A-Za-z0-9]+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const tok = m[0];
    for (let w = 2; w <= 2 * MAX_K; w += 2) {
      if (tok.length % w) continue;
      const shape = shapeOf(tok, 0, w);
      if (!shape || !conforms(tok, shape)) continue;
      let letters = 0;
      for (const ch of shape) if (ch === 'L') letters++;
      if (letters * 2 !== w) continue;
      let list = parts.get(shape);
      if (!list) parts.set(shape, (list = []));
      list.push(tok);
    }
  }
  const out = new Map<string, string>();
  for (const [shape, list] of parts) out.set(shape, list.join(''));
  return out;
}

/** The stream captured by a user pattern (group 1, else the whole match), separators dropped. */
export function streamFromPattern(text: string, pattern: RegExp): string {
  const re = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g',
  );
  let out = '';
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === '') {
      re.lastIndex++;
      continue;
    }
    out += (m[1] ?? m[0]).replace(/[^A-Z0-9]/g, '');
  }
  return out;
}

/** Decode a conforming stream with one scheme. `maxBlocks` bounds the work (for ranking). */
export function decodeStream(
  stream: string,
  scheme: Scheme,
  maxBlocks = Infinity,
): { bytes: Uint8Array; overflow: number } {
  const { shape, base, pairing } = scheme;
  const w = shape.length;
  const k = w / 2;
  const lp: number[] = [];
  const dp: number[] = [];
  for (let i = 0; i < w; i++) (shape[i] === 'L' ? lp : dp).push(i);
  const blocks = Math.min(Math.floor(stream.length / w), maxBlocks);
  const out = new Uint8Array(blocks * k);
  let overflow = 0;
  let o = 0;
  for (let b = 0; b < blocks; b++) {
    const at = b * w;
    for (let i = 0; i < k; i++) {
      const v =
        (stream.charCodeAt(at + lp[i]!) - 65 + base) * 10 +
        (stream.charCodeAt(at + dp[pairing[i]!]!) - 48);
      if (v > 255 || v < 0) overflow++;
      out[o++] = v & 0xff;
    }
  }
  return { bytes: out, overflow };
}

/** Bytes typed as hex ("ffd8", "FF D8 FF") or as text. */
export function parseExpected(s: string): Uint8Array | null {
  const t = s.trim();
  if (!t) return null;
  const hex = t.replace(/^0x/i, '').replace(/[\s:]/g, '');
  if (/^([0-9a-f]{2})+$/i.test(hex) && /[0-9]/.test(hex) && !/[g-z]/i.test(t)) {
    return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  }
  return Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0) & 0xff));
}

function indexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** Score a decoded sample: proof (file, flag, the expected plaintext) far above text. */
export function judge(
  bytes: Uint8Array,
  overflow: number,
  expected: Uint8Array | null,
): Pick<Reading, 'score' | 'looks' | 'sig'> {
  if (!bytes.length) return { score: 0, looks: 'noise' };
  const penalty = overflow ? -1000 : 0;
  if (expected) {
    const at = indexOf(bytes, expected);
    if (at >= 0) return { score: 900 - Math.min(at, 100) + penalty, looks: 'expected' };
  }
  const text = latin1Decode(bytes.subarray(0, 4096));
  if (FLAG_RE.test(text)) return { score: 700 + penalty, looks: 'flag' };
  const sig = strongSignature(bytes);
  if (sig) return { score: 600 + sig.magic.length + penalty, looks: 'file', sig };
  const pts = plaintextScore(text);
  if (MARKUP.test(text) && pts > 40) return { score: 300 + pts + penalty, looks: 'markup' };
  return { score: pts + penalty, looks: pts >= 45 ? 'text' : 'noise' };
}

const preview = (b: Uint8Array): string =>
  latin1Decode(b.subarray(0, 48)).replace(/[^\x20-\x7e]/g, '·');

/** Shapes with fewer blocks than this are coincidences (a stray "A1" in prose). */
export const MIN_BLOCKS = 4;

/**
 * Rank every scheme over the streams found in the text (or over one forced stream). Best first.
 * Shapes are tried from the most to the least frequent, at most `maxShapes` of them.
 */
export function rankReadings(
  streams: Map<string, string>,
  expected: Uint8Array | null,
  maxShapes = 8,
): Reading[] {
  const shapes = [...streams.entries()]
    .map(([shape, s]) => ({ shape, s, blocks: Math.floor(s.length / shape.length) }))
    .filter((x) => x.blocks >= MIN_BLOCKS)
    .sort((a, b) => b.blocks * b.shape.length - a.blocks * a.shape.length)
    .slice(0, maxShapes);
  const out: Reading[] = [];
  for (const { shape, s, blocks } of shapes) {
    for (const pairing of permutations(shape.length / 2)) {
      for (const base of [0, 1] as const) {
        const scheme: Scheme = { shape, base, pairing };
        const { bytes, overflow } = decodeStream(s, scheme, SAMPLE_BLOCKS);
        out.push({
          scheme,
          blocks,
          overflow,
          ...judge(bytes, overflow, expected),
          preview: preview(bytes),
        });
      }
    }
  }
  return out.sort((a, b) => b.score - a.score || b.blocks - a.blocks);
}

/** For a stream forced by a pattern: one entry per shape it fully conforms to. */
export function streamsForForced(stream: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const shape of allShapes()) if (conforms(stream, shape)) out.set(shape, stream);
  return out;
}

/** "LLDD, A = 0, (L1,D1) (L2,D2)" */
export function describeScheme(s: Scheme): string {
  const pairs = s.pairing.map((d, i) => `(L${i + 1},D${d + 1})`).join(' ');
  return `${s.shape}, A = ${s.base}, ${pairs}`;
}

export interface Layer {
  scheme: Scheme;
  blocks: number;
  bytes: Uint8Array;
  overflow: number;
  looks: Reading['looks'];
  sig?: Signature;
}

/**
 * Peel nested layers with one scheme: while the output is text that itself holds enough blocks
 * of the same shape, and decoding them gives something (a file, a flag, markup, text), go on.
 */
export function peel(first: Layer, maxLayers: number): Layer[] {
  const layers = [first];
  while (layers.length < maxLayers) {
    const last = layers[layers.length - 1]!;
    if (last.looks !== 'markup' && last.looks !== 'text' && last.looks !== 'expected') break;
    const inner = collectStreams(latin1Decode(last.bytes)).get(last.scheme.shape);
    if (!inner) break;
    const blocks = Math.floor(inner.length / last.scheme.shape.length);
    if (blocks < 16) break;
    const { bytes, overflow } = decodeStream(inner, last.scheme);
    if (overflow) break;
    const j = judge(bytes, overflow, null);
    if (j.looks === 'noise') break;
    layers.push({ scheme: last.scheme, blocks, bytes, overflow, looks: j.looks, sig: j.sig });
  }
  return layers;
}
