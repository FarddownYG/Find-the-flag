/**
 * The Unix crypt(3) password hashes found in /etc/shadow: md5crypt ($1$), sha256crypt ($5$) and
 * sha512crypt ($6$). Enough to verify a candidate password against a shadow entry in the browser
 * (for the weak ones), and to recognise the scheme. bcrypt/yescrypt are not implemented here —
 * they are exported as a GPU command instead.
 *
 * Ported from the public reference algorithms (Poul-Henning Kamp's md5crypt and Ulrich Drepper's
 * sha-crypt) and anchored in the tests on `openssl passwd -1/-5/-6` output.
 */
import { createMD5, createSHA256, createSHA512 } from 'hash-wasm';
import { utf8Encode } from '../../lib/bytes';

const B64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** crypt(3)'s little-endian base64: n characters from the low 6 bits of v upward. */
function to64(v: number, n: number): string {
  let out = '';
  let x = v;
  for (let i = 0; i < n; i++) {
    out += B64[x & 0x3f];
    x = Math.floor(x / 64);
  }
  return out;
}

type Hasher = (parts: Uint8Array[]) => Uint8Array;

async function makeHashers(): Promise<{ md5: Hasher; sha256: Hasher; sha512: Hasher }> {
  const md5h = await createMD5();
  const sha256h = await createSHA256();
  const sha512h = await createSHA512();
  const wrap = (h: {
    init: () => void;
    update: (b: Uint8Array) => void;
    digest: (t: 'binary') => Uint8Array;
  }): Hasher => {
    return (parts) => {
      h.init();
      for (const p of parts) h.update(p);
      return h.digest('binary');
    };
  };
  return { md5: wrap(md5h), sha256: wrap(sha256h), sha512: wrap(sha512h) };
}

/** Build the hashers once; the returned object cracks many candidates without re-init. */
export interface Crypt3 {
  verify: (password: string | Uint8Array, setting: string) => string | null;
}

const repeatTo = (block: Uint8Array, n: number): Uint8Array => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = block[i % block.length]!;
  return out;
};

// ---------- md5crypt ($1$) ----------

function md5crypt(h: Hasher, pw: Uint8Array, salt: Uint8Array): string {
  const magic = utf8Encode('$1$');
  let final = h([pw, salt, pw]); // "alternate" sum
  const parts: Uint8Array[] = [pw, magic, salt];
  for (let i = pw.length; i > 0; i -= 16) parts.push(final.subarray(0, Math.min(16, i)));
  for (let i = pw.length; i > 0; i >>= 1)
    parts.push((i & 1) === 1 ? new Uint8Array(1) : pw.subarray(0, 1));
  final = h(parts);
  for (let i = 0; i < 1000; i++) {
    const p: Uint8Array[] = [];
    p.push((i & 1) === 1 ? pw : final);
    if (i % 3 !== 0) p.push(salt);
    if (i % 7 !== 0) p.push(pw);
    p.push((i & 1) === 1 ? final : pw);
    final = h(p);
  }
  const m = final;
  return (
    to64((m[0]! << 16) | (m[6]! << 8) | m[12]!, 4) +
    to64((m[1]! << 16) | (m[7]! << 8) | m[13]!, 4) +
    to64((m[2]! << 16) | (m[8]! << 8) | m[14]!, 4) +
    to64((m[3]! << 16) | (m[9]! << 8) | m[15]!, 4) +
    to64((m[4]! << 16) | (m[10]! << 8) | m[5]!, 4) +
    to64(m[11]!, 2)
  );
}

// ---------- sha256crypt / sha512crypt ($5$ / $6$) ----------

const SHA256_PERM: [number, number, number][] = [
  [0, 10, 20],
  [21, 1, 11],
  [12, 22, 2],
  [3, 13, 23],
  [24, 4, 14],
  [15, 25, 5],
  [6, 16, 26],
  [27, 7, 17],
  [18, 28, 8],
  [9, 19, 29],
];
const SHA512_PERM: [number, number, number][] = [
  [0, 21, 42],
  [22, 43, 1],
  [44, 2, 23],
  [3, 24, 45],
  [25, 46, 4],
  [47, 5, 26],
  [6, 27, 48],
  [28, 49, 7],
  [50, 8, 29],
  [9, 30, 51],
  [31, 52, 10],
  [53, 11, 32],
  [12, 33, 54],
  [34, 55, 13],
  [56, 14, 35],
  [15, 36, 57],
  [37, 58, 16],
  [59, 17, 38],
  [18, 39, 60],
  [40, 61, 19],
  [62, 20, 41],
];

function shacrypt(
  h: Hasher,
  bits: 256 | 512,
  pw: Uint8Array,
  salt: Uint8Array,
  rounds: number,
): string {
  const size = bits === 512 ? 64 : 32;
  const b = h([pw, salt, pw]); // digest B
  const aParts: Uint8Array[] = [pw, salt];
  for (let n = pw.length; n > 0; n -= size) aParts.push(b.subarray(0, Math.min(size, n)));
  for (let n = pw.length; n > 0; n >>= 1) aParts.push((n & 1) === 1 ? b : pw);
  let a = h(aParts); // digest A

  const dp = h(Array.from({ length: pw.length }, () => pw));
  const p = repeatTo(dp, pw.length);
  const ds = h(Array.from({ length: 16 + a[0]! }, () => salt));
  const s = repeatTo(ds, salt.length);

  let c = a;
  for (let i = 0; i < rounds; i++) {
    const parts: Uint8Array[] = [];
    parts.push((i & 1) === 1 ? p : c);
    if (i % 3 !== 0) parts.push(s);
    if (i % 7 !== 0) parts.push(p);
    parts.push((i & 1) === 1 ? c : p);
    c = h(parts);
  }
  a = c;

  const perm = bits === 512 ? SHA512_PERM : SHA256_PERM;
  let out = '';
  for (const [x, y, z] of perm) out += to64((a[x]! << 16) | (a[y]! << 8) | a[z]!, 4);
  if (bits === 512) out += to64(a[63]!, 2);
  else out += to64((a[31]! << 8) | a[30]!, 3);
  return out;
}

/** Parse a crypt setting "$id$[rounds=N$]salt[$...]" into scheme, salt and rounds. */
function parseSetting(setting: string): { id: string; salt: string; rounds: number } | null {
  const m = /^\$([156])\$(?:rounds=(\d+)\$)?([^$]{0,16})/.exec(setting);
  if (!m) return null;
  let rounds = m[2] ? Math.min(999999999, Math.max(1000, +m[2])) : 5000;
  if (m[1] === '1') rounds = 1000; // md5crypt is fixed
  return { id: m[1]!, salt: m[3] ?? '', rounds };
}

export async function initCrypt3(): Promise<Crypt3> {
  const h = await makeHashers();
  const verify = (password: string | Uint8Array, setting: string): string | null => {
    const parsed = parseSetting(setting);
    if (!parsed) return null;
    const pw = typeof password === 'string' ? utf8Encode(password) : password;
    const salt = utf8Encode(parsed.salt);
    if (parsed.id === '1') {
      const hash = md5crypt(h.md5, pw, salt);
      return `$1$${parsed.salt}$${hash}`;
    }
    const bits = parsed.id === '6' ? 512 : 256;
    const hash = shacrypt(bits === 512 ? h.sha512 : h.sha256, bits, pw, salt, parsed.rounds);
    const roundsPart = /\$rounds=\d+\$/.test(setting) ? `rounds=${parsed.rounds}$` : '';
    return `$${parsed.id}$${roundsPart}${parsed.salt}$${hash}`;
  };
  return { verify };
}

/** True when `password` produces exactly the target crypt hash. */
export function matchesCrypt(c: Crypt3, password: string | Uint8Array, target: string): boolean {
  const got = c.verify(password, target);
  return got !== null && got === target;
}
