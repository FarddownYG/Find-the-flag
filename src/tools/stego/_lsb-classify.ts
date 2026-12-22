/**
 * "Does this extracted bit stream look like something?" shared by the image LSB tool and the
 * audio one: a flag, a file (magic bytes), a length-prefixed text, readable text, or a readable
 * stretch after a short header. Pure functions on bytes; the callers word the result.
 */
import { latin1Decode, u32be, u32le } from '../../lib/bytes';
import { identify, type Signature } from '../../lib/signatures';

/** Stricter than the shell's flag pattern: random noise must not look like prefix{...}. */
export const FLAG_RE = /[A-Za-z][A-Za-z0-9_-]{2,24}\{[\x21-\x7a|~]{4,200}\}/;

/** Inside the braces, from this length on, random bytes practically never match FLAG_RE. */
const SOLID_BODY = 8;
/** A flag this close to the start is where a message begins (after a length prefix at most). */
const NEAR_START = 8;

/**
 * The first flag of a stream that is not a coincidence. A scan reads over a million bytes of low
 * bits per image: in 1 noisy photo out of 130, something like "H3U{dRg@}" turns up in there. Deep
 * in a stream, a short body therefore needs a known prefix (flag, CTF...).
 */
export function findStreamFlag(b: Uint8Array): { at: number; flag: string } | null {
  for (const m of latin1Decode(b).matchAll(new RegExp(FLAG_RE, 'g'))) {
    const body = m[0].length - m[0].indexOf('{') - 2;
    if (m.index <= NEAR_START || body >= SOLID_BODY || /(?:flag|ctf|ftf)\{/i.test(m[0])) {
      return { at: m.index, flag: m[0] };
    }
  }
  return null;
}

export const isPrintable = (b: number): boolean =>
  (b >= 0x20 && b < 0x7f) || b === 9 || b === 10 || b === 13;

/** Bytes of the UTF-8 character (not a C1 control) starting at `i`, or 0. */
function utf8Length(b: Uint8Array, i: number): number {
  const lead = b[i]!;
  const length = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : 0;
  if (!length || (lead === 0xc2 && b[i + 1]! < 0xa0)) return 0;
  for (let k = 1; k < length; k++) if ((b[i + k]! & 0xc0) !== 0x80) return 0;
  return length;
}

/**
 * Bytes of the readable run that starts at `from`: printable ASCII, then also accented and other
 * UTF-8 characters (a run never starts on one: noise would).
 */
export function printableRun(b: Uint8Array, from = 0): number {
  let n = 0;
  while (from + n < b.length) {
    if (isPrintable(b[from + n]!)) n++;
    else {
      const length = n ? utf8Length(b, from + n) : 0;
      if (!length) break;
      n += length;
    }
  }
  return n;
}

/** The first bytes as text, anything unreadable shown as a dot. */
export const preview = (b: Uint8Array, max = 64): string =>
  latin1Decode(b.subarray(0, max)).replace(/[^\x20-\x7e]/g, '·');

/** A signature with at least three fixed magic bytes: a real file, not a coincidence. */
export const strongSignature = (b: Uint8Array): Signature | undefined =>
  identify(b).find((s) => !s.weak && s.magic.filter((m) => m !== null).length >= 3);

export type StreamKind = 'flag' | 'file' | 'prefixed' | 'text' | 'inner';

/** Better kinds first: a flag beats a file beats a length-prefixed text beats plain text. */
export const KIND_TIER: Record<StreamKind, number> = {
  flag: 5,
  file: 4,
  prefixed: 3,
  text: 2,
  inner: 1,
};

export interface StreamHit {
  kind: StreamKind;
  /** Larger is better within a kind. */
  score: number;
  /** Where the interesting data starts in the stream. */
  start: number;
  /** flag: offset of the flag. */
  flagAt?: number;
  /** file: the signature of the file at offset 0. */
  sig?: Signature;
  /** prefixed: the length the 32-bit prefix announces, and its byte order. */
  length?: number;
  little?: boolean;
  /** text and inner: length of the readable run. */
  count?: number;
}

/** Decide whether an extracted prefix looks like something: file, flag, or readable text. */
export function classifyStream(b: Uint8Array): StreamHit | null {
  if (b.length < 6) return null;
  let min = 255;
  let max = 0;
  for (const x of b) {
    if (x < min) min = x;
    if (x > max) max = x;
  }
  if (min === max) return null; // a constant plane carries no message

  const run = printableRun(b);
  const found = findStreamFlag(b);
  if (found) {
    const flagAt = found.at;
    return { kind: 'flag', score: (flagAt === 0 ? 10000 : 0) + run, start: flagAt, flagAt };
  }
  const sig = strongSignature(b);
  if (sig) return { kind: 'file', score: sig.magic.length, start: 0, sig };
  for (const little of [false, true]) {
    const len = little ? u32le(b, 0) : u32be(b, 0);
    const payload = b.subarray(4);
    if (
      len >= 6 &&
      len <= 0x1000000 &&
      printableRun(payload) >= Math.min(len, 6) &&
      printableRun(payload) >= 6
    ) {
      return { kind: 'prefixed', score: Math.min(len, run), start: 4, length: len, little };
    }
  }
  const distinct = new Set(b.subarray(0, run)).size;
  if (run >= 6 && distinct >= 3) return { kind: 'text', score: run, start: 0, count: run };
  // A long readable stretch after a short header or padding.
  let i = 0;
  while (i < b.length) {
    const r = printableRun(b, i);
    if (r >= 24 && new Set(b.subarray(i, i + r)).size >= 6) {
      return { kind: 'inner', score: r, start: i, count: r };
    }
    i += Math.max(1, r);
  }
  return null;
}
