import { cbc, gcm } from '@noble/ciphers/aes.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { TripleDes } from '../crypto/_des';
import { cbcCrypt } from '../crypto/_modes';
import { bytesToLong, longToBytes, modPow } from '../crypto/_bigint';
import type { TlsParse } from './_tls-handshake';
import { md5, sha1, sha256, sha384 } from 'hash-wasm';
import { deriveKeyBlock, deriveMasterSecret, tlsPrf } from './_tls-prf';

/** Raw RSA private operation then PKCS#1 v1.5 type 2 unpadding. Returns the payload or null. */
export function rsaDecryptPkcs1(
  block: Uint8Array,
  key: { n: bigint; d: bigint },
): Uint8Array | null {
  const k = longToBytes(key.n).length;
  const c = bytesToLong(block);
  if (c >= key.n) return null;
  const raw = longToBytes(modPow(c, key.d, key.n));
  if (raw.length > k) return null;
  const em = new Uint8Array(k);
  em.set(raw, k - raw.length);
  if (em[0] !== 0x00 || em[1] !== 0x02) return null;
  let i = 2;
  while (i < k && em[i] !== 0x00) i++;
  if (i >= k || i < 10) return null;
  return em.slice(i + 1);
}

export interface DecryptedRecord {
  dir: 0 | 1;
  seq: number;
  plaintext: Uint8Array;
}

export interface TlsDecryptResult {
  ok: boolean;
  reason?: string;
  preMaster?: Uint8Array;
  masterSecret?: Uint8Array;
  records?: DecryptedRecord[];
  c2sPlain?: Uint8Array;
  s2cPlain?: Uint8Array;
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

interface HsMsg {
  type: number;
  raw: Uint8Array;
}

/** Handshake messages carried by the clear-text records of one direction (those before its ChangeCipherSpec). */
function clearHandshake(parse: TlsParse, dir: 0 | 1): HsMsg[] {
  const parts: Uint8Array[] = [];
  for (const r of parse.records) {
    if (r.dir !== dir) continue;
    if (r.type === 20) break;
    if (r.type === 22) parts.push(r.fragment);
  }
  const all = concat(parts);
  const msgs: HsMsg[] = [];
  for (let o = 0; o + 4 <= all.length;) {
    const len = (all[o + 1]! << 16) | (all[o + 2]! << 8) | all[o + 3]!;
    if (o + 4 + len > all.length) break;
    msgs.push({ type: all[o]!, raw: all.slice(o, o + 4 + len) });
    o += 4 + len;
  }
  return msgs;
}

/** Extension ids echoed by the ServerHello (extended_master_secret 0x17, encrypt_then_mac 0x16 ...). */
function serverHelloExtensions(sh: Uint8Array | undefined): Set<number> {
  const ids = new Set<number>();
  if (!sh) return ids;
  let o = 4 + 2 + 32;
  o += 1 + sh[o]!;
  o += 3;
  if (o + 2 > sh.length) return ids;
  const end = Math.min(sh.length, o + 2 + ((sh[o]! << 8) | sh[o + 1]!));
  o += 2;
  while (o + 4 <= end) {
    ids.add((sh[o]! << 8) | sh[o + 1]!);
    o += 4 + ((sh[o + 2]! << 8) | sh[o + 3]!);
  }
  return ids;
}

async function hashBin(
  name: 'md5' | 'sha1' | 'sha256' | 'sha384',
  data: Uint8Array,
): Promise<Uint8Array> {
  const fn = { md5, sha1, sha256, sha384 }[name];
  const hex = await fn(data);
  return Uint8Array.from(hex.match(/../g) ?? [], (x) => parseInt(x, 16));
}

/** RFC 7627 session_hash: hash of ClientHello..ClientKeyExchange, MD5||SHA1 before TLS 1.2. */
async function sessionHash(
  parse: TlsParse,
  prf: 'sha256' | 'sha384' | 'legacy',
): Promise<Uint8Array | null> {
  const c = clearHandshake(parse, 0);
  const sAll = clearHandshake(parse, 1);
  const done = sAll.findIndex((m) => m.type === 14);
  const s = done < 0 ? sAll : sAll.slice(0, done + 1);
  const cke = c.findIndex((m) => m.type === 16);
  if (cke < 0 || s.length === 0) return null;
  const data = concat([...c.slice(0, 1), ...s, ...c.slice(1, cke + 1)].map((m) => m.raw));
  if (prf === 'legacy') return concat([await hashBin('md5', data), await hashBin('sha1', data)]);
  return hashBin(prf, data);
}

const fail = (reason: string): TlsDecryptResult => ({ ok: false, reason });

/** Checks shared by both entries: suite, cipher, randoms and version must be usable for CBC decryption. */
function checkCommon(parse: TlsParse): TlsDecryptResult | null {
  const hs = parse.handshake;
  const suite = hs.cipherSuite;
  if (!suite) return fail('suite inconnue');
  if (suite.aead) {
    if (!/^(AES_(128|256)_GCM|CHACHA20_POLY1305)$/.test(suite.enc))
      return fail('chiffre AEAD non géré');
    if (hs.version !== 0x0303) return fail('AEAD exige TLS 1.2');
  } else if (!/^(AES_(128|256)|3DES_EDE)_CBC$/.test(suite.enc)) return fail('chiffre non géré');
  if (!hs.clientRandom || !hs.serverRandom)
    return fail('randoms client/serveur absents de la capture');
  if (![0x0301, 0x0302, 0x0303].includes(hs.version)) return fail('version TLS non gérée');
  return null;
}

/** CBC block decryption without padding removal: AES via the vetted library, 3DES via the local DES module. */
function cbcDecrypt(enc: string, key: Uint8Array, iv: Uint8Array, ct: Uint8Array): Uint8Array {
  if (enc === '3DES_EDE_CBC') return cbcCrypt(new TripleDes(key), iv, ct, true);
  return cbc(key, iv, { disablePadding: true }).decrypt(ct);
}

export async function decryptTlsSession(
  parse: TlsParse,
  priv: { n: bigint; d: bigint },
): Promise<TlsDecryptResult> {
  const hs = parse.handshake;
  const suite = hs.cipherSuite;
  if (!suite) return fail('suite inconnue');
  if (suite.kx !== 'RSA')
    return fail(
      `échange ${suite.kx} : la clé privée ne suffit pas (fournir un keylog SSLKEYLOGFILE)`,
    );
  const bad = checkCommon(parse);
  if (bad) return bad;
  const epm = hs.encryptedPreMaster;
  if (!epm) return fail('premaster chiffré absent de la capture');

  const preMaster = rsaDecryptPkcs1(epm, priv);
  if (!preMaster) return fail('premaster illisible (mauvaise clé privée ?)');
  if (preMaster.length !== 48) return fail('premaster longueur inattendue');

  const masterSecret = await masterFromPreMaster(parse, preMaster);
  if (!masterSecret) return fail('extended master secret négocié mais handshake incomplet');
  const res = await decryptWithMaster(parse, masterSecret);
  return res.ok ? { ...res, preMaster } : res;
}

/** Decrypts from a known master secret (e.g. a SSLKEYLOGFILE CLIENT_RANDOM line): works for DHE/ECDHE too. */
export async function decryptTlsSessionWithMaster(
  parse: TlsParse,
  masterSecret: Uint8Array,
): Promise<TlsDecryptResult> {
  const bad = checkCommon(parse);
  if (bad) return bad;
  if (masterSecret.length !== 48)
    return fail('master secret de longueur inattendue (48 octets attendus)');
  return decryptWithMaster(parse, masterSecret);
}

async function masterFromPreMaster(
  parse: TlsParse,
  preMaster: Uint8Array,
): Promise<Uint8Array | null> {
  const hs = parse.handshake;
  const suite = hs.cipherSuite!;
  const exts = serverHelloExtensions(clearHandshake(parse, 1).find((m) => m.type === 2)?.raw);
  if (exts.has(0x17)) {
    const sh = await sessionHash(parse, suite.prfHash);
    if (!sh) return null;
    return tlsPrf(preMaster, 'extended master secret', sh, 48, suite.prfHash);
  }
  return deriveMasterSecret(preMaster, hs.clientRandom!, hs.serverRandom!, suite.prfHash);
}

async function decryptWithMaster(
  parse: TlsParse,
  masterSecret: Uint8Array,
): Promise<TlsDecryptResult> {
  const hs = parse.handshake;
  const suite = hs.cipherSuite!;
  const cr = hs.clientRandom!;
  const sr = hs.serverRandom!;
  const exts = serverHelloExtensions(clearHandshake(parse, 1).find((m) => m.type === 2)?.raw);
  if (suite.aead) return decryptAead(parse, masterSecret);
  const etm = exts.has(0x16);
  const { macKeyLen, keyLen, blockLen } = suite;
  const implicitIv = hs.version === 0x0301;
  const kb = await deriveKeyBlock(
    masterSecret,
    cr,
    sr,
    2 * macKeyLen + 2 * keyLen + (implicitIv ? 2 * blockLen : 0),
    suite.prfHash,
  );
  let o = macKeyLen * 2;
  const keys: [Uint8Array, Uint8Array] = [
    kb.slice(o, o + keyLen),
    kb.slice(o + keyLen, o + 2 * keyLen),
  ];
  o += 2 * keyLen;
  const chain: [Uint8Array | null, Uint8Array | null] = implicitIv
    ? [kb.slice(o, o + blockLen), kb.slice(o + blockLen, o + 2 * blockLen)]
    : [null, null];

  // Every record after a direction's ChangeCipherSpec is encrypted (Finished included): all of them
  // advance the TLS 1.0 implicit-IV chain, only ApplicationData is reported.
  const sealed: { dir: 0 | 1; seq: number; type: number; data: Uint8Array }[] = [];
  const afterCcs: [boolean, boolean] = [false, false];
  for (const r of parse.records) {
    if (r.type === 20) afterCcs[r.dir] = true;
    else if (afterCcs[r.dir])
      sealed.push({ dir: r.dir, seq: r.seq, type: r.type, data: r.fragment });
  }
  const records: DecryptedRecord[] = [];
  try {
    for (const rec of sealed) {
      const body = etm ? rec.data.slice(0, Math.max(0, rec.data.length - macKeyLen)) : rec.data;
      let iv: Uint8Array;
      let ct: Uint8Array;
      if (implicitIv) {
        iv = chain[rec.dir]!;
        ct = body;
        if (ct.length >= blockLen) chain[rec.dir] = ct.slice(ct.length - blockLen);
      } else {
        iv = body.slice(0, blockLen);
        ct = body.slice(blockLen);
      }
      if (ct.length === 0 || ct.length % blockLen !== 0)
        return fail('record chiffré de longueur invalide');
      const buf = cbcDecrypt(suite.enc, keys[rec.dir], iv, ct);
      if (rec.type !== 23) continue;
      const padLen = buf[buf.length - 1]!;
      const end = buf.length - (padLen + 1) - (etm ? 0 : macKeyLen);
      if (end < 0) return fail('padding TLS invalide (clé ou suite incorrecte ?)');
      records.push({ dir: rec.dir, seq: rec.seq, plaintext: buf.slice(0, end) });
    }
  } catch (e) {
    return fail(`déchiffrement impossible : ${e instanceof Error ? e.message : String(e)}`);
  }
  const byDir = (d: 0 | 1): Uint8Array =>
    concat(records.filter((r) => r.dir === d).map((r) => r.plaintext));
  return { ok: true, masterSecret, records, c2sPlain: byDir(0), s2cPlain: byDir(1) };
}

/**
 * TLS 1.2 AEAD suites. AES-GCM (RFC 5288): key_block = write keys + implicit IVs, an 8-byte explicit
 * nonce leads each fragment. ChaCha20-Poly1305 (RFC 7905): 12-byte IV XOR sequence, nothing sent.
 */
async function decryptAead(parse: TlsParse, masterSecret: Uint8Array): Promise<TlsDecryptResult> {
  const hs = parse.handshake;
  const suite = hs.cipherSuite!;
  const { keyLen, fixedIvLen } = suite;
  const chacha = suite.enc === 'CHACHA20_POLY1305';
  const explicit = chacha ? 0 : 8;
  const kb = await deriveKeyBlock(
    masterSecret,
    hs.clientRandom!,
    hs.serverRandom!,
    2 * keyLen + 2 * fixedIvLen,
    suite.prfHash,
  );
  const keys: [Uint8Array, Uint8Array] = [kb.slice(0, keyLen), kb.slice(keyLen, 2 * keyLen)];
  const ivs: [Uint8Array, Uint8Array] = [
    kb.slice(2 * keyLen, 2 * keyLen + fixedIvLen),
    kb.slice(2 * keyLen + fixedIvLen, 2 * keyLen + 2 * fixedIvLen),
  ];
  const afterCcs: [boolean, boolean] = [false, false];
  const counter: [number, number] = [0, 0]; // record sequence number per direction, 0 = encrypted Finished
  const records: DecryptedRecord[] = [];
  try {
    for (const r of parse.records) {
      if (r.type === 20) {
        afterCcs[r.dir] = true;
        continue;
      }
      if (!afterCcs[r.dir]) continue;
      const seq = counter[r.dir]++;
      const frag = r.fragment;
      if (frag.length < explicit + 16) return fail('record GCM trop court');
      const aad = new Uint8Array(13);
      const dv = new DataView(aad.buffer);
      dv.setUint32(4, seq);
      aad[8] = r.type;
      dv.setUint16(9, hs.version);
      dv.setUint16(11, frag.length - explicit - 16);
      const nonce = concat([ivs[r.dir], frag.slice(0, explicit)]);
      if (chacha) for (let i = 0; i < 8; i++) nonce[4 + i]! ^= aad[i]!;
      const aead = chacha ? chacha20poly1305 : gcm;
      const plain = aead(keys[r.dir], nonce, aad).decrypt(frag.slice(explicit));
      if (r.type === 23) records.push({ dir: r.dir, seq, plaintext: plain });
    }
  } catch (e) {
    return fail(`déchiffrement GCM impossible : ${e instanceof Error ? e.message : String(e)}`);
  }
  const byDir = (d: 0 | 1): Uint8Array =>
    concat(records.filter((x) => x.dir === d).map((x) => x.plaintext));
  return { ok: true, masterSecret, records, c2sPlain: byDir(0), s2cPlain: byDir(1) };
}
