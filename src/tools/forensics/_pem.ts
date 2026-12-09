// PEM armor + RSA key readers (PKCS#1 / PKCS#8 / SPKI), built on the DER parser.
import { bitLength } from '../crypto/_bigint';
import { type Asn1Node, childAt, derInteger, oidToString, parseDer } from './_asn1';

export interface PemBlock {
  label: string;
  der: Uint8Array;
}

export interface RsaPrivateKey {
  n: bigint;
  e: bigint;
  d: bigint;
  p: bigint;
  q: bigint;
  dp: bigint;
  dq: bigint;
  qinv: bigint;
  bits: number;
}

const RSA_OID = '1.2.840.113549.1.1.1';

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function parsePem(text: string): PemBlock[] {
  const re = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  const out: PemBlock[] = [];
  for (const m of text.matchAll(re)) {
    const body = (m[2] ?? '')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '' && !l.includes(':'))
      .join('')
      .replace(/\s+/g, '');
    try {
      out.push({ label: m[1] ?? '', der: b64decode(body) });
    } catch (err) {
      throw new Error(`PEM: invalid base64 in ${m[1]} block`, { cause: err });
    }
  }
  return out;
}

export function parsePkcs1PrivateKey(der: Uint8Array): RsaPrivateKey {
  const seq = parseDer(der);
  if (seq.tag !== 0x10 || seq.cls !== 0 || seq.children.length < 9) {
    throw new Error('PKCS#1: RSAPrivateKey SEQUENCE with 9 integers expected');
  }
  const v = seq.children.slice(0, 9).map((c) => derInteger(c));
  const [, n = 0n, e = 0n, d = 0n, pp = 0n, q = 0n, dp = 0n, dq = 0n, qinv = 0n] = v;
  return { n, e, d, p: pp, q, dp, dq, qinv, bits: bitLength(n) };
}

export function parsePkcs8PrivateKey(der: Uint8Array): RsaPrivateKey {
  const seq = parseDer(der);
  if (seq.tag !== 0x10 || seq.children.length < 3)
    throw new Error('PKCS#8: PrivateKeyInfo expected');
  const algo = childAt(seq, 1);
  const oid = childAt(algo, 0);
  if (oid.tag !== 0x06) throw new Error('PKCS#8: missing algorithm OID');
  const s = oidToString(oid.content);
  if (s !== RSA_OID) throw new Error(`PKCS#8: not an RSA key (algorithm ${s})`);
  const octets = childAt(seq, 2);
  if (octets.tag !== 0x04) throw new Error('PKCS#8: privateKey OCTET STRING expected');
  return parsePkcs1PrivateKey(octets.content);
}

function rsaFromPkcs1Public(node: Asn1Node): { n: bigint; e: bigint; bits: number } {
  if (node.tag !== 0x10 || node.children.length < 2)
    throw new Error('RSAPublicKey SEQUENCE{n,e} expected');
  const n = derInteger(childAt(node, 0));
  const e = derInteger(childAt(node, 1));
  return { n, e, bits: bitLength(n) };
}

/** Accepts PKCS#1 RSAPublicKey or an SPKI wrapper. */
export function parseRsaPublicKeyDer(der: Uint8Array): { n: bigint; e: bigint; bits: number } {
  const seq = parseDer(der);
  if (seq.tag !== 0x10 || seq.children.length < 2)
    throw new Error('RSA public key: SEQUENCE expected');
  const a = childAt(seq, 0);
  const b = childAt(seq, 1);
  if (a.tag === 0x02) return rsaFromPkcs1Public(seq);
  if (a.tag === 0x10 && b.tag === 0x03) {
    const oid = childAt(a, 0);
    if (oid.tag !== 0x06) throw new Error('SPKI: missing algorithm OID');
    const s = oidToString(oid.content);
    if (s !== RSA_OID) throw new Error(`SPKI: not an RSA key (algorithm ${s})`);
    if (b.content.length < 1 || b.content[0] !== 0)
      throw new Error('SPKI: unexpected BIT STRING padding');
    return rsaFromPkcs1Public(parseDer(b.content.subarray(1)));
  }
  throw new Error('RSA public key: neither PKCS#1 nor SPKI');
}

export function loadRsaPrivateKey(input: Uint8Array | string): RsaPrivateKey {
  let text: string | null = null;
  if (typeof input === 'string') text = input;
  else {
    const head = new TextDecoder('latin1').decode(input.subarray(0, 64));
    if (head.includes('-----BEGIN')) text = new TextDecoder('latin1').decode(input);
  }
  if (text !== null) {
    const blocks = parsePem(text);
    for (const b of blocks) {
      if (b.label === 'PRIVATE KEY') return parsePkcs8PrivateKey(b.der);
      if (b.label === 'RSA PRIVATE KEY') return parsePkcs1PrivateKey(b.der);
    }
    const labels = blocks.map((b) => b.label).join(', ') || 'none';
    throw new Error(`No RSA private key in PEM (blocks found: ${labels})`);
  }
  const der = input as Uint8Array;
  const errors: string[] = [];
  for (const f of [parsePkcs1PrivateKey, parsePkcs8PrivateKey]) {
    try {
      return f(der);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  throw new Error(`No RSA private key found (raw DER): ${errors.join(' | ')}`);
}
