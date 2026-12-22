/**
 * TLS record layer and handshake reader. It works on the byte streams of each direction (already
 * reassembled by the pcap layer) and extracts what is needed to decrypt a TLS session that used
 * RSA key exchange: both randoms, the negotiated suite, the server certificate and the
 * EncryptedPreMasterSecret. It never throws on damaged input: problems become warnings.
 */
import { type X509Cert, parseCertificate } from './_x509';

export type KeyExchange = 'RSA' | 'DHE' | 'ECDHE' | 'DH' | 'ECDH' | 'unknown';

export interface TlsCipherSuite {
  id: number;
  name: string;
  kx: KeyExchange;
  enc: string;
  keyLen: number;
  fixedIvLen: number;
  blockLen: number;
  macKeyLen: number;
  mac: string;
  prfHash: 'sha256' | 'sha384' | 'legacy';
  aead: boolean;
  /** TLS 1.3 suite (AEAD + HKDF hash; key exchange is negotiated separately). */
  tls13: boolean;
}

/** type 20 CCS, 21 Alert, 22 Handshake, 23 AppData; dir 0 = client to server; seq = index in its direction. */
export interface TlsRecord {
  type: number;
  version: number;
  fragment: Uint8Array;
  dir: 0 | 1;
  seq: number;
}

export interface TlsHandshake {
  clientRandom: Uint8Array | null;
  serverRandom: Uint8Array | null;
  version: number;
  clientVersion: number;
  isSsl2ClientHello: boolean;
  cipherSuite: TlsCipherSuite | null;
  certificatesDer: Uint8Array[];
  serverCert: X509Cert | null;
  hasServerKeyExchange: boolean;
  encryptedPreMaster: Uint8Array | null;
  sessionId: Uint8Array | null;
  sni: string | null;
}

export interface TlsParse {
  records: TlsRecord[];
  handshake: TlsHandshake;
  appData: { dir: 0 | 1; seq: number; data: Uint8Array }[];
  warnings: string[];
}

// ---------------------------------------------------------------- cipher suites

interface EncSpec {
  enc: string;
  keyLen: number;
  fixedIvLen: number;
  blockLen: number;
  aead: boolean;
}
interface MacSpec {
  mac: string;
  macKeyLen: number;
  prf: 'sha256' | 'sha384' | 'legacy';
}

const ENC: Record<string, EncSpec> = {
  A128: { enc: 'AES_128_CBC', keyLen: 16, fixedIvLen: 0, blockLen: 16, aead: false },
  A256: { enc: 'AES_256_CBC', keyLen: 32, fixedIvLen: 0, blockLen: 16, aead: false },
  D3: { enc: '3DES_EDE_CBC', keyLen: 24, fixedIvLen: 0, blockLen: 8, aead: false },
  RC4: { enc: 'RC4_128', keyLen: 16, fixedIvLen: 0, blockLen: 0, aead: false },
  G128: { enc: 'AES_128_GCM', keyLen: 16, fixedIvLen: 4, blockLen: 0, aead: true },
  G256: { enc: 'AES_256_GCM', keyLen: 32, fixedIvLen: 4, blockLen: 0, aead: true },
  C20: { enc: 'CHACHA20_POLY1305', keyLen: 32, fixedIvLen: 12, blockLen: 0, aead: true },
};
const MAC: Record<string, MacSpec> = {
  SHA: { mac: 'SHA', macKeyLen: 20, prf: 'legacy' },
  SHA256: { mac: 'SHA256', macKeyLen: 32, prf: 'sha256' },
  SHA384: { mac: 'SHA384', macKeyLen: 48, prf: 'sha384' },
  MD5: { mac: 'MD5', macKeyLen: 16, prf: 'legacy' },
  AEAD256: { mac: '', macKeyLen: 0, prf: 'sha256' },
  AEAD384: { mac: '', macKeyLen: 0, prf: 'sha384' },
};

/** [id, name, enc key, mac key]. kx is derived from the name. */
const SUITES: [number, string, string, string][] = [
  [0x0004, 'TLS_RSA_WITH_RC4_128_MD5', 'RC4', 'MD5'],
  [0x0005, 'TLS_RSA_WITH_RC4_128_SHA', 'RC4', 'SHA'],
  [0x000a, 'TLS_RSA_WITH_3DES_EDE_CBC_SHA', 'D3', 'SHA'],
  [0x002f, 'TLS_RSA_WITH_AES_128_CBC_SHA', 'A128', 'SHA'],
  [0x0035, 'TLS_RSA_WITH_AES_256_CBC_SHA', 'A256', 'SHA'],
  [0x003c, 'TLS_RSA_WITH_AES_128_CBC_SHA256', 'A128', 'SHA256'],
  [0x003d, 'TLS_RSA_WITH_AES_256_CBC_SHA256', 'A256', 'SHA256'],
  [0x009c, 'TLS_RSA_WITH_AES_128_GCM_SHA256', 'G128', 'AEAD256'],
  [0x009d, 'TLS_RSA_WITH_AES_256_GCM_SHA384', 'G256', 'AEAD384'],
  [0x0033, 'TLS_DHE_RSA_WITH_AES_128_CBC_SHA', 'A128', 'SHA'],
  [0x0039, 'TLS_DHE_RSA_WITH_AES_256_CBC_SHA', 'A256', 'SHA'],
  [0x0067, 'TLS_DHE_RSA_WITH_AES_128_CBC_SHA256', 'A128', 'SHA256'],
  [0x006b, 'TLS_DHE_RSA_WITH_AES_256_CBC_SHA256', 'A256', 'SHA256'],
  [0x009e, 'TLS_DHE_RSA_WITH_AES_128_GCM_SHA256', 'G128', 'AEAD256'],
  [0x009f, 'TLS_DHE_RSA_WITH_AES_256_GCM_SHA384', 'G256', 'AEAD384'],
  [0xc013, 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA', 'A128', 'SHA'],
  [0xc014, 'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA', 'A256', 'SHA'],
  [0xc02f, 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', 'G128', 'AEAD256'],
  [0xc030, 'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384', 'G256', 'AEAD384'],
  [0x0016, 'TLS_DHE_RSA_WITH_3DES_EDE_CBC_SHA', 'D3', 'SHA'],
  [0xc008, 'TLS_ECDHE_ECDSA_WITH_3DES_EDE_CBC_SHA', 'D3', 'SHA'],
  [0xc012, 'TLS_ECDHE_RSA_WITH_3DES_EDE_CBC_SHA', 'D3', 'SHA'],
  [0xc009, 'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA', 'A128', 'SHA'],
  [0xc00a, 'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA', 'A256', 'SHA'],
  [0xc023, 'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256', 'A128', 'SHA256'],
  [0xc024, 'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA384', 'A256', 'SHA384'],
  [0xc027, 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256', 'A128', 'SHA256'],
  [0xc028, 'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA384', 'A256', 'SHA384'],
  [0xc02b, 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', 'G128', 'AEAD256'],
  [0xc02c, 'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384', 'G256', 'AEAD384'],
  [0xcca8, 'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256', 'C20', 'AEAD256'],
  [0xcca9, 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256', 'C20', 'AEAD256'],
  [0xccaa, 'TLS_DHE_RSA_WITH_CHACHA20_POLY1305_SHA256', 'C20', 'AEAD256'],
];

function kxFromName(name: string): KeyExchange {
  if (name.startsWith('TLS_RSA_WITH')) return 'RSA';
  if (name.startsWith('TLS_ECDHE_')) return 'ECDHE';
  if (name.startsWith('TLS_DHE_')) return 'DHE';
  if (name.startsWith('TLS_ECDH_')) return 'ECDH';
  if (name.startsWith('TLS_DH_')) return 'DH';
  return 'unknown';
}

const TLS13_SUITES: Record<
  number,
  { name: string; enc: string; keyLen: number; hash: 'sha256' | 'sha384' }
> = {
  0x1301: { name: 'TLS_AES_128_GCM_SHA256', enc: 'AES_128_GCM', keyLen: 16, hash: 'sha256' },
  0x1302: { name: 'TLS_AES_256_GCM_SHA384', enc: 'AES_256_GCM', keyLen: 32, hash: 'sha384' },
  0x1303: {
    name: 'TLS_CHACHA20_POLY1305_SHA256',
    enc: 'CHACHA20_POLY1305',
    keyLen: 32,
    hash: 'sha256',
  },
};

export function lookupCipherSuite(id: number): TlsCipherSuite | null {
  const t13 = TLS13_SUITES[id];
  if (t13) {
    return {
      id,
      name: t13.name,
      kx: 'ECDHE',
      enc: t13.enc,
      keyLen: t13.keyLen,
      fixedIvLen: 12,
      blockLen: 0,
      macKeyLen: 0,
      mac: '',
      prfHash: t13.hash,
      aead: true,
      tls13: true,
    };
  }
  const row = SUITES.find((s) => s[0] === id);
  if (!row) return null;
  const e = ENC[row[2]];
  const m = MAC[row[3]];
  if (!e || !m) return null;
  return {
    id,
    name: row[1],
    kx: kxFromName(row[1]),
    enc: e.enc,
    keyLen: e.keyLen,
    fixedIvLen: e.fixedIvLen,
    blockLen: e.blockLen,
    macKeyLen: m.macKeyLen,
    mac: m.mac,
    prfHash: m.prf,
    aead: e.aead,
    tls13: false,
  };
}

// ---------------------------------------------------------------- records

const MAX_RECORDS = 200000;

function readRecords(data: Uint8Array, start: number, dir: 0 | 1, warnings: string[]): TlsRecord[] {
  const out: TlsRecord[] = [];
  const label = dir === 0 ? 'client' : 'server';
  let pos = start;
  while (pos < data.length && out.length < MAX_RECORDS) {
    if (data.length - pos < 5) {
      warnings.push(`${label}: truncated record header (${data.length - pos} byte(s))`);
      break;
    }
    const type = data[pos] ?? 0;
    const version = ((data[pos + 1] ?? 0) << 8) | (data[pos + 2] ?? 0);
    const len = ((data[pos + 3] ?? 0) << 8) | (data[pos + 4] ?? 0);
    if (type < 20 || type > 24 || version >> 8 !== 3) {
      warnings.push(`${label}: not a TLS record at offset ${pos}, stopping`);
      break;
    }
    const end = pos + 5 + len;
    if (end > data.length) {
      warnings.push(
        `${label}: truncated record #${out.length} (needs ${len} bytes, ${data.length - pos - 5} available)`,
      );
      break;
    }
    out.push({ type, version, fragment: data.subarray(pos + 5, end), dir, seq: out.length });
    pos = end;
  }
  return out;
}

function ssl2HelloLength(c2s: Uint8Array): number {
  if (c2s.length >= 3 && ((c2s[0] ?? 0) & 0x80) !== 0 && c2s[2] === 0x01) {
    return 2 + ((((c2s[0] ?? 0) & 0x7f) << 8) | (c2s[1] ?? 0));
  }
  return 0;
}

export function parseTlsRecords(c2s: Uint8Array, s2c: Uint8Array): TlsRecord[] {
  const warnings: string[] = [];
  return [
    ...readRecords(c2s, Math.min(ssl2HelloLength(c2s), c2s.length), 0, warnings),
    ...readRecords(s2c, 0, 1, warnings),
  ];
}

// ---------------------------------------------------------------- handshake

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

interface HsMessage {
  type: number;
  body: Uint8Array;
}

/** Handshake messages of one direction, stopping at ChangeCipherSpec (what follows is encrypted). */
function handshakeMessages(records: TlsRecord[], label: string, warnings: string[]): HsMessage[] {
  const frags: Uint8Array[] = [];
  for (const r of records) {
    if (r.type === 20) break;
    if (r.type === 22) frags.push(r.fragment);
  }
  const data = concat(frags);
  const out: HsMessage[] = [];
  let pos = 0;
  while (data.length - pos >= 4) {
    const type = data[pos] ?? 0;
    const len = ((data[pos + 1] ?? 0) << 16) | ((data[pos + 2] ?? 0) << 8) | (data[pos + 3] ?? 0);
    if (pos + 4 + len > data.length) {
      warnings.push(`${label}: truncated handshake message type ${type}`);
      break;
    }
    out.push({ type, body: data.subarray(pos + 4, pos + 4 + len) });
    pos += 4 + len;
  }
  return out;
}

class Cursor {
  pos = 0;
  constructor(readonly b: Uint8Array) {}
  get left(): number {
    return this.b.length - this.pos;
  }
  u8(): number | null {
    if (this.left < 1) return null;
    return this.b[this.pos++] ?? 0;
  }
  u16(): number | null {
    if (this.left < 2) return null;
    const v = ((this.b[this.pos] ?? 0) << 8) | (this.b[this.pos + 1] ?? 0);
    this.pos += 2;
    return v;
  }
  bytes(n: number): Uint8Array | null {
    if (n < 0 || this.left < n) return null;
    const v = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
}

function parseSni(ext: Uint8Array): string | null {
  const c = new Cursor(ext);
  const listLen = c.u16();
  if (listLen === null) return null;
  while (c.left >= 3) {
    const nameType = c.u8();
    const len = c.u16();
    if (nameType === null || len === null) return null;
    const v = c.bytes(len);
    if (!v) return null;
    if (nameType === 0) return new TextDecoder('latin1').decode(v);
  }
  return null;
}

function readExtensions(c: Uint8Array | null): Map<number, Uint8Array> {
  const out = new Map<number, Uint8Array>();
  if (!c) return out;
  const cur = new Cursor(c);
  while (cur.left >= 4) {
    const t = cur.u16();
    const l = cur.u16();
    if (t === null || l === null) break;
    const v = cur.bytes(l);
    if (!v) break;
    out.set(t, v);
  }
  return out;
}

function parseClientHello(body: Uint8Array, hs: TlsHandshake, warnings: string[]): void {
  const c = new Cursor(body);
  const ver = c.u16();
  const random = c.bytes(32);
  const sidLen = c.u8();
  const sid = sidLen === null ? null : c.bytes(sidLen);
  if (ver === null || !random || !sid) {
    warnings.push('ClientHello truncated');
    return;
  }
  hs.clientVersion = ver;
  hs.clientRandom = random.slice();
  hs.sessionId = sid.slice();
  const csLen = c.u16();
  if (csLen !== null) c.bytes(csLen);
  const compLen = c.u8();
  if (compLen !== null) c.bytes(compLen);
  const extLen = c.u16();
  const exts = readExtensions(extLen === null ? null : c.bytes(extLen));
  const sni = exts.get(0);
  if (sni) hs.sni = parseSni(sni);
}

function parseServerHello(body: Uint8Array, hs: TlsHandshake, warnings: string[]): void {
  const c = new Cursor(body);
  const ver = c.u16();
  const random = c.bytes(32);
  const sidLen = c.u8();
  const sid = sidLen === null ? null : c.bytes(sidLen);
  const suite = c.u16();
  if (ver === null || !random || !sid || suite === null) {
    warnings.push('ServerHello truncated');
    return;
  }
  hs.version = ver;
  hs.serverRandom = random.slice();
  hs.sessionId = sid.slice();
  const known = lookupCipherSuite(suite);
  // RFC 5246 5: TLS 1.2 uses the SHA-256 PRF, also with the older SHA-1 and MD5 suites.
  hs.cipherSuite =
    known && ver === 0x0303 && known.prfHash === 'legacy' ? { ...known, prfHash: 'sha256' } : known;
  if (!hs.cipherSuite)
    warnings.push(`unknown cipher suite 0x${suite.toString(16).padStart(4, '0')}`);
}

function parseCertificateMsg(body: Uint8Array, hs: TlsHandshake, warnings: string[]): void {
  const c = new Cursor(body);
  const hi = c.u8();
  const lo = c.u16();
  if (hi === null || lo === null) {
    warnings.push('Certificate message truncated');
    return;
  }
  const total = (hi << 16) | lo;
  const list = c.bytes(Math.min(total, c.left));
  if (!list) return;
  const lc = new Cursor(list);
  while (lc.left >= 3) {
    const h = lc.u8() ?? 0;
    const l = lc.u16() ?? 0;
    const der = lc.bytes((h << 16) | l);
    if (!der) {
      warnings.push('certificate chain truncated');
      break;
    }
    hs.certificatesDer.push(der.slice());
  }
  const first = hs.certificatesDer[0];
  if (first) {
    try {
      hs.serverCert = parseCertificate(first);
    } catch (e) {
      warnings.push(
        `server certificate not parseable: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

function parseClientKeyExchange(body: Uint8Array, hs: TlsHandshake): void {
  if (body.length >= 2) {
    const announced = ((body[0] ?? 0) << 8) | (body[1] ?? 0);
    if (body.length - 2 === announced) {
      hs.encryptedPreMaster = body.slice(2);
      return;
    }
  }
  hs.encryptedPreMaster = body.slice();
}

function parseSsl2ClientHello(c2s: Uint8Array, hs: TlsHandshake, warnings: string[]): void {
  hs.isSsl2ClientHello = true;
  const total = ssl2HelloLength(c2s);
  const msg = c2s.subarray(2, Math.min(total, c2s.length));
  const c = new Cursor(msg);
  c.u8(); // msg_type
  const ver = c.u16();
  const specLen = c.u16();
  const sidLen = c.u16();
  const chLen = c.u16();
  const specs = specLen === null ? null : c.bytes(specLen);
  const sid = sidLen === null ? null : c.bytes(sidLen);
  const ch = chLen === null ? null : c.bytes(chLen);
  if (ver === null || !specs || !sid || !ch) {
    warnings.push('SSLv2 ClientHello truncated');
    return;
  }
  hs.clientVersion = ver;
  hs.sessionId = sid.slice();
  const random = new Uint8Array(32);
  const n = Math.min(ch.length, 32);
  random.set(ch.subarray(ch.length - n), 32 - n);
  hs.clientRandom = random;
}

export function parseTls(c2s: Uint8Array, s2c: Uint8Array): TlsParse {
  const warnings: string[] = [];
  const hs: TlsHandshake = {
    clientRandom: null,
    serverRandom: null,
    version: 0,
    clientVersion: 0,
    isSsl2ClientHello: false,
    cipherSuite: null,
    certificatesDer: [],
    serverCert: null,
    hasServerKeyExchange: false,
    encryptedPreMaster: null,
    sessionId: null,
    sni: null,
  };

  const v2len = ssl2HelloLength(c2s);
  if (v2len > 0) parseSsl2ClientHello(c2s, hs, warnings);

  const cRecs = readRecords(c2s, Math.min(v2len, c2s.length), 0, warnings);
  const sRecs = readRecords(s2c, 0, 1, warnings);
  const records = [...cRecs, ...sRecs];

  for (const m of handshakeMessages(cRecs, 'client', warnings)) {
    if (m.type === 1 && !hs.isSsl2ClientHello) parseClientHello(m.body, hs, warnings);
    else if (m.type === 16) parseClientKeyExchange(m.body, hs);
  }
  for (const m of handshakeMessages(sRecs, 'server', warnings)) {
    if (m.type === 2) parseServerHello(m.body, hs, warnings);
    else if (m.type === 11) parseCertificateMsg(m.body, hs, warnings);
    else if (m.type === 12) hs.hasServerKeyExchange = true;
  }

  const appData = records
    .filter((r) => r.type === 23)
    .map((r) => ({ dir: r.dir, seq: r.seq, data: r.fragment }));

  return { records, handshake: hs, appData, warnings };
}
