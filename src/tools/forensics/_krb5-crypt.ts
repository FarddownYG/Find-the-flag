/**
 * Just enough RFC 3961 / 3962 / 4757 Kerberos cryptography to verify a candidate password against
 * an AS-REQ PA-ENC-TIMESTAMP (krb5pa): etype 23 (RC4-HMAC), 17 (AES128-CTS-HMAC-SHA1-96) and 18
 * (AES256). "Verify" means decrypt the pre-auth blob and check its integrity tag — a wrong password
 * fails the tag, so there are no false positives.
 *
 * The algorithm is ported from the public MIT/Impacket reference and anchored in the tests on
 * hashcat's own example hashes (modes 19800 / 19900, password "hashcat").
 */
import { createHmac, type Hmac } from '../crypto/_hmac';
import { blockCipher } from '../crypto/_symmetric';
import { pbkdf2Hmac } from '../crypto/_symmetric';
import { rc4 } from '../crypto/_rc4';
import type { BlockCipher } from '../crypto/_modes';
import { concatBytes, utf8Encode } from '../../lib/bytes';
import { children, readTlv } from './_krb5-asn1';
import { createMD4 } from 'hash-wasm';

/** Key usage for the AS-REQ PA-ENC-TIMESTAMP (RFC 4120 §7.5.1). */
export const KU_AS_REQ_PA_ENC_TIMESTAMP = 1;
const AES_ITERATIONS = 4096;

export interface Primitives {
  md4: (b: Uint8Array) => Uint8Array;
  hmacMd5: Hmac;
  hmacSha1: Hmac;
}

/** Build the reusable hashers once, so the wordlist loop pays no per-candidate setup. */
export async function initPrimitives(): Promise<Primitives> {
  const h = await createMD4();
  const md4 = (b: Uint8Array) => {
    h.init();
    h.update(b);
    return h.digest('binary');
  };
  return { md4, hmacMd5: await createHmac('md5'), hmacSha1: await createHmac('sha1') };
}

// ---------- byte helpers ----------

function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
  const n = Math.min(a.length, b.length);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

const utf16le = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = (c >> 8) & 0xff;
  }
  return out;
};

const le32 = (n: number): Uint8Array =>
  Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const be32 = (n: number): Uint8Array =>
  Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);

// ---------- RFC 3961 n-fold ----------

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

function rotateRight(buf: Uint8Array, nbits: number): Uint8Array {
  const len = buf.length;
  const nbytes = Math.floor(nbits / 8) % len;
  const remain = nbits % 8;
  const out = new Uint8Array(len);
  const at = (i: number) => buf[((i % len) + len) % len]!;
  for (let i = 0; i < len; i++)
    out[i] = ((at(i - nbytes) >> remain) | ((at(i - nbytes - 1) << (8 - remain)) & 0xff)) & 0xff;
  return out;
}

function addOnesComplement(a: Uint8Array, b: Uint8Array): Uint8Array {
  const n = a.length;
  const v = new Array<number>(n);
  for (let i = 0; i < n; i++) v[i] = a[i]! + b[i]!;
  while (v.some((x) => x & ~0xff)) {
    const nv = new Array<number>(n);
    for (let i = 0; i < n; i++) nv[i] = (v[(i - n + 1 + n) % n]! >> 8) + (v[i]! & 0xff);
    for (let i = 0; i < n; i++) v[i] = nv[i]!;
  }
  return Uint8Array.from(v.map((x) => x & 0xff));
}

export function nfold(input: Uint8Array, nbytes: number): Uint8Array {
  const slen = input.length;
  const lcm = (nbytes * slen) / gcd(nbytes, slen);
  const copies = lcm / slen;
  let big: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < copies; i++) big = concatBytes(big, rotateRight(input, 13 * i));
  let acc: Uint8Array | null = null;
  for (let p = 0; p < lcm; p += nbytes) {
    const slice = big.subarray(p, p + nbytes);
    acc = acc ? addOnesComplement(acc, slice) : slice.slice();
  }
  return acc ?? new Uint8Array(nbytes);
}

// ---------- AES (etype 17 / 18), CBC with ciphertext stealing ----------

const ecbEnc = (c: BlockCipher, block: Uint8Array): Uint8Array => {
  const b = block.slice();
  c.encryptBlock(b);
  return b;
};
const ecbDec = (c: BlockCipher, block: Uint8Array): Uint8Array => {
  const b = block.slice();
  c.decryptBlock(b);
  return b;
};

/** RFC 3961 derive(): n-fold the constant, then AES-ECB feedback until seedsize bytes. */
function deriveKey(
  key: Uint8Array,
  constant: Uint8Array,
  seedsize: number,
  aes: 'aes-128' | 'aes-256',
): Uint8Array {
  const c = blockCipher(aes, key);
  let block = nfold(constant, 16);
  let seed: Uint8Array = new Uint8Array(0);
  while (seed.length < seedsize) {
    block = ecbEnc(c, block);
    seed = concatBytes(seed, block);
  }
  return seed.subarray(0, seedsize);
}

async function stringToKeyAes(
  pw: string,
  salt: string,
  seedsize: number,
  aes: 'aes-128' | 'aes-256',
): Promise<Uint8Array> {
  const seed = await pbkdf2Hmac(utf8Encode(pw), utf8Encode(salt), 'sha1', AES_ITERATIONS, seedsize);
  return deriveKey(seed, utf8Encode('kerberos'), seedsize, aes);
}

const usageKey = (
  base: Uint8Array,
  usage: number,
  kind: number,
  seedsize: number,
  aes: 'aes-128' | 'aes-256',
) => deriveKey(base, concatBytes(be32(usage), Uint8Array.of(kind)), seedsize, aes);

function cbcEncrypt(c: BlockCipher, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  let prev = iv;
  for (let p = 0; p < data.length; p += 16) {
    const block = ecbEnc(c, xor(data.subarray(p, p + 16), prev));
    out.set(block, p);
    prev = block;
  }
  return out;
}

const zeropad = (b: Uint8Array, bs: number): Uint8Array =>
  b.length % bs === 0 ? b : concatBytes(b, new Uint8Array(bs - (b.length % bs)));

/** AES-CBC-CTS encrypt with a zero IV (RFC 3962 basic_encrypt). */
function ctsEncrypt(c: BlockCipher, plain: Uint8Array): Uint8Array {
  const ct = cbcEncrypt(c, new Uint8Array(16), zeropad(plain, 16));
  if (plain.length <= 16) return ct;
  const n = ct.length;
  const lastlen = plain.length % 16 || 16;
  return concatBytes(
    ct.subarray(0, n - 32),
    ct.subarray(n - 16),
    ct.subarray(n - 32, n - 16).subarray(0, lastlen),
  );
}

/** AES-CBC-CTS decrypt with a zero IV (RFC 3962 basic_decrypt). */
function ctsDecrypt(c: BlockCipher, ct: Uint8Array): Uint8Array {
  if (ct.length === 16) return ecbDec(c, ct);
  const blocks: Uint8Array[] = [];
  for (let p = 0; p < ct.length; p += 16) blocks.push(ct.subarray(p, Math.min(p + 16, ct.length)));
  const lastlen = blocks[blocks.length - 1]!.length;
  let prev = new Uint8Array(16);
  let out: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < blocks.length - 2; i++) {
    out = concatBytes(out, xor(ecbDec(c, blocks[i]!), prev));
    prev = blocks[i]!.slice();
  }
  const b = ecbDec(c, blocks[blocks.length - 2]!);
  const cLast = blocks[blocks.length - 1]!;
  const lastPlain = xor(b.subarray(0, lastlen), cLast);
  const finalInput = concatBytes(cLast, b.subarray(lastlen));
  out = concatBytes(out, xor(ecbDec(c, finalInput), prev));
  return concatBytes(out, lastPlain);
}

// ---------- public verify / encrypt ----------

export interface Verdict {
  ok: boolean;
  /** Decrypted plaintext with the confounder stripped, when ok. */
  plaintext: Uint8Array | null;
}

/** Default Kerberos salt for a principal: UPPER-REALM followed by the user name. */
export const defaultSalt = (realm: string, user: string): string => realm.toUpperCase() + user;

/**
 * Verify a password against a krb5pa cipher (key usage 1). Returns ok=true only when the integrity
 * tag matches, so a wrong password never validates.
 */
export async function verifyKrb5pa(
  prims: Primitives,
  etype: number,
  pw: string,
  salt: string,
  cipher: Uint8Array,
): Promise<Verdict> {
  if (etype === 23) {
    const key = prims.md4(utf16le(pw));
    const ki = prims.hmacMd5(key, le32(KU_AS_REQ_PA_ENC_TIMESTAMP));
    if (cipher.length < 24) return { ok: false, plaintext: null };
    const cksum = cipher.subarray(0, 16);
    const ke = prims.hmacMd5(ki, cksum);
    const plain = rc4(ke, cipher.subarray(16));
    const ok = equal(prims.hmacMd5(ki, plain), cksum);
    return { ok, plaintext: ok ? plain.subarray(8) : null };
  }
  const aes = etype === 18 ? 'aes-256' : 'aes-128';
  const seedsize = etype === 18 ? 32 : 16;
  const base = await stringToKeyAes(pw, salt, seedsize, aes);
  const ke = usageKey(base, KU_AS_REQ_PA_ENC_TIMESTAMP, 0xaa, seedsize, aes);
  const ki = usageKey(base, KU_AS_REQ_PA_ENC_TIMESTAMP, 0x55, seedsize, aes);
  if (cipher.length < 16 + 12) return { ok: false, plaintext: null };
  const enc = cipher.subarray(0, cipher.length - 12);
  const mac = cipher.subarray(cipher.length - 12);
  const plain = ctsDecrypt(blockCipher(aes, ke), enc);
  const ok = equal(prims.hmacSha1(ki, plain).subarray(0, 12), mac);
  return { ok, plaintext: ok ? plain.subarray(16) : null };
}

/**
 * Encrypt a PA-ENC-TIMESTAMP plaintext under a password (the inverse of verify). Only used to
 * build fixtures with a known password; the extractor never needs it.
 */
export async function encryptKrb5pa(
  prims: Primitives,
  etype: number,
  pw: string,
  salt: string,
  plaintext: Uint8Array,
  confounder: Uint8Array,
): Promise<Uint8Array> {
  if (etype === 23) {
    const key = prims.md4(utf16le(pw));
    const ki = prims.hmacMd5(key, le32(KU_AS_REQ_PA_ENC_TIMESTAMP));
    const data = concatBytes(confounder.subarray(0, 8), plaintext);
    const cksum = prims.hmacMd5(ki, data);
    const ke = prims.hmacMd5(ki, cksum);
    return concatBytes(cksum, rc4(ke, data));
  }
  const aes = etype === 18 ? 'aes-256' : 'aes-128';
  const seedsize = etype === 18 ? 32 : 16;
  const base = await stringToKeyAes(pw, salt, seedsize, aes);
  const ke = usageKey(base, KU_AS_REQ_PA_ENC_TIMESTAMP, 0xaa, seedsize, aes);
  const ki = usageKey(base, KU_AS_REQ_PA_ENC_TIMESTAMP, 0x55, seedsize, aes);
  const data = concatBytes(confounder.subarray(0, 16), plaintext);
  const enc = ctsEncrypt(blockCipher(aes, ke), data);
  const mac = prims.hmacSha1(ki, data).subarray(0, 12);
  return concatBytes(enc, mac);
}

/** Parse the PA-ENC-TS-ENC timestamp (seconds since the epoch) out of a decrypted pre-auth blob. */
export function parsePaTimestamp(plain: Uint8Array): number | null {
  try {
    const seq = children(readTlv(plain, 0).content);
    const tsField = seq.find((t) => t.tag === 0);
    if (!tsField) return null;
    const gt = readTlv(tsField.content, 0).content; // GeneralizedTime "YYYYMMDDHHMMSSZ"
    const s = String.fromCharCode(...gt);
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z?$/.exec(s);
    if (!m) return null;
    return Math.floor(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000);
  } catch {
    return null;
  }
}

/** Build a PA-ENC-TS-ENC DER body for a timestamp (fixtures only). */
export function buildPaTsEnc(epochSec: number): Uint8Array {
  const d = new Date(epochSec * 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  const s = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  const time = concatBytes(Uint8Array.of(0x18, s.length), utf8Encode(s)); // GeneralizedTime
  const ctx0 = concatBytes(Uint8Array.of(0xa0, time.length), time);
  return concatBytes(Uint8Array.of(0x30, ctx0.length), ctx0);
}
