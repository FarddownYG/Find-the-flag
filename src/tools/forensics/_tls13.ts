/**
 * TLS 1.3 record decryption from an NSS keylog (RFC 8446). The handshake is encrypted in 1.3 and
 * there is no RSA key exchange, so the only way in is the traffic secrets of an SSLKEYLOGFILE:
 * per direction a handshake epoch first, then the application epoch.
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { gcm } from '@noble/ciphers/aes.js';
import { createHmac } from '../crypto/_hmac';
import type { TlsParse } from './_tls-handshake';
import { secretByLabel, type KeylogEntry } from './_tls-keylog';

export interface Tls13DecryptResult {
  ok: boolean;
  reason?: string;
  c2sPlain: Uint8Array;
  s2cPlain: Uint8Array;
  records: { dir: 0 | 1; contentType: number; plaintext: Uint8Array }[];
}

type Hmac = (key: Uint8Array, msg: Uint8Array) => Uint8Array;

/** HKDF-Expand-Label with an empty context (RFC 8446 section 7.1). */
function expandLabel(hmac: Hmac, secret: Uint8Array, label: string, len: number): Uint8Array {
  const full = new TextEncoder().encode(`tls13 ${label}`);
  const info = new Uint8Array(2 + 1 + full.length + 1);
  info[0] = (len >> 8) & 0xff;
  info[1] = len & 0xff;
  info[2] = full.length;
  info.set(full, 3);
  info[3 + full.length] = 0;
  const out = new Uint8Array(len);
  let prev: Uint8Array = new Uint8Array(0);
  let pos = 0;
  for (let i = 1; pos < len; i++) {
    const msg = new Uint8Array(prev.length + info.length + 1);
    msg.set(prev, 0);
    msg.set(info, prev.length);
    msg[msg.length - 1] = i;
    prev = hmac(secret, msg);
    const n = Math.min(prev.length, len - pos);
    out.set(prev.subarray(0, n), pos);
    pos += n;
  }
  return out;
}

interface Epoch {
  key: Uint8Array;
  iv: Uint8Array;
  seq: number;
}

function makeEpoch(hmac: Hmac, secret: Uint8Array, keyLen: number): Epoch {
  return {
    key: expandLabel(hmac, secret, 'key', keyLen),
    iv: expandLabel(hmac, secret, 'iv', 12),
    seq: 0,
  };
}

function tryOpen(
  chacha: boolean,
  ep: Epoch,
  header: Uint8Array,
  body: Uint8Array,
): Uint8Array | null {
  const nonce = ep.iv.slice();
  let s = ep.seq;
  for (let i = 11; i >= 4 && s > 0; i--) {
    nonce[i] = (nonce[i] ?? 0) ^ (s % 256);
    s = Math.floor(s / 256);
  }
  try {
    const cipher = chacha ? chacha20poly1305(ep.key, nonce, header) : gcm(ep.key, nonce, header);
    return cipher.decrypt(body);
  } catch {
    return null;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function fail(reason: string): Tls13DecryptResult {
  return {
    ok: false,
    reason,
    c2sPlain: new Uint8Array(0),
    s2cPlain: new Uint8Array(0),
    records: [],
  };
}

export async function decryptTls13(
  parse: TlsParse,
  keylog: KeylogEntry[],
): Promise<Tls13DecryptResult> {
  const suite = parse.handshake.cipherSuite;
  if (!suite?.tls13) return fail('not a TLS 1.3 session');
  const cr = parse.handshake.clientRandom;
  if (!cr) return fail('ClientHello random not found');
  const secrets = {
    chs: secretByLabel(keylog, 'CLIENT_HANDSHAKE_TRAFFIC_SECRET', cr),
    shs: secretByLabel(keylog, 'SERVER_HANDSHAKE_TRAFFIC_SECRET', cr),
    cap: secretByLabel(keylog, 'CLIENT_TRAFFIC_SECRET_0', cr),
    sap: secretByLabel(keylog, 'SERVER_TRAFFIC_SECRET_0', cr),
  };
  if (!secrets.cap || !secrets.sap)
    return fail('keylog TLS1.3 incomplet (application secrets missing)');

  const hmac = await createHmac(suite.prfHash === 'sha384' ? 'sha384' : 'sha256');
  const chacha = suite.id === 0x1303;
  const epochs: [Epoch | null, Epoch][] = [
    [
      secrets.chs ? makeEpoch(hmac, secrets.chs, suite.keyLen) : null,
      makeEpoch(hmac, secrets.cap, suite.keyLen),
    ],
    [
      secrets.shs ? makeEpoch(hmac, secrets.shs, suite.keyLen) : null,
      makeEpoch(hmac, secrets.sap, suite.keyLen),
    ],
  ];

  const records: Tls13DecryptResult['records'] = [];
  const plain: Uint8Array[][] = [[], []];
  for (const r of parse.records) {
    // Only protected records (outer type 23) are decrypted; plaintext hello/CCS/alerts are skipped.
    if (r.type !== 23) continue;
    const header = new Uint8Array([
      23,
      0x03,
      0x03,
      r.fragment.length >> 8,
      r.fragment.length & 0xff,
    ]);
    const [hsEp, appEp] = epochs[r.dir]!;
    let used: Epoch | null = null;
    let pt: Uint8Array | null = null;
    if (hsEp) {
      pt = tryOpen(chacha, hsEp, header, r.fragment);
      if (pt) used = hsEp;
    }
    if (!pt) {
      pt = tryOpen(chacha, appEp, header, r.fragment);
      if (pt) used = appEp;
    }
    if (!pt || !used) continue;
    used.seq += 1;
    let end = pt.length;
    while (end > 0 && pt[end - 1] === 0) end--;
    if (end === 0) continue;
    const contentType = pt[end - 1]!;
    const content = pt.slice(0, end - 1);
    records.push({ dir: r.dir, contentType, plaintext: content });
    if (contentType === 23) plain[r.dir]!.push(content);
  }
  if (records.length === 0) return fail('no TLS 1.3 record could be decrypted with this keylog');
  return {
    ok: true,
    c2sPlain: concat(plain[0]!),
    s2cPlain: concat(plain[1]!),
    records,
  };
}
