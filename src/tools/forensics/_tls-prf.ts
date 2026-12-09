import { createHmac } from '../crypto/_hmac';

export type PrfHash = 'sha256' | 'sha384' | 'legacy';

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** P_hash (RFC 5246 5): A(0) = seed, A(i) = HMAC(secret, A(i-1)), output = HMAC(secret, A(i) || seed)... */
export async function pHash(
  hash: 'md5' | 'sha1' | 'sha256' | 'sha384',
  secret: Uint8Array,
  seed: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const hmac = await createHmac(hash);
  const out = new Uint8Array(length);
  let a = seed;
  let filled = 0;
  while (filled < length) {
    a = hmac(secret, a);
    const block = hmac(secret, concat(a, seed));
    const take = Math.min(block.length, length - filled);
    out.set(block.subarray(0, take), filled);
    filled += take;
  }
  return out;
}

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** TLS PRF: 1.2 uses P_SHA256/384, 1.0/1.1 ('legacy') XORs P_MD5 and P_SHA1 over the two secret halves. */
export async function tlsPrf(
  secret: Uint8Array,
  label: string,
  seed: Uint8Array,
  length: number,
  prf: PrfHash,
): Promise<Uint8Array> {
  const full = concat(ascii(label), seed);
  if (prf !== 'legacy') return pHash(prf, secret, full, length);
  const half = Math.ceil(secret.length / 2);
  const s1 = secret.subarray(0, half);
  const s2 = secret.subarray(secret.length - half);
  const [a, b] = await Promise.all([
    pHash('md5', s1, full, length),
    pHash('sha1', s2, full, length),
  ]);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

export function deriveMasterSecret(
  preMaster: Uint8Array,
  clientRandom: Uint8Array,
  serverRandom: Uint8Array,
  prf: PrfHash,
): Promise<Uint8Array> {
  return tlsPrf(preMaster, 'master secret', concat(clientRandom, serverRandom), 48, prf);
}

/** Note the inverted random order versus the master secret: server_random || client_random. */
export function deriveKeyBlock(
  master: Uint8Array,
  clientRandom: Uint8Array,
  serverRandom: Uint8Array,
  length: number,
  prf: PrfHash,
): Promise<Uint8Array> {
  return tlsPrf(master, 'key expansion', concat(serverRandom, clientRandom), length, prf);
}
