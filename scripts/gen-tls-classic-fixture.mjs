// Génère un fixture TLS 1.0 CLASSIQUE (AES128-SHA, RSA statique, MAC-then-encrypt, SANS extended_master_secret
// ni encrypt_then_mac) par un générateur de référence indépendant (primitives node:crypto, aucun proxy OpenSSL).
// Usage : node scripts/gen-tls-classic-fixture.mjs → écrit src/tools/forensics/_tls-fixtures-classic.ts
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FLAG = 'FTF{tls10_classic_mte_recovered}';
const OUT = new URL('../src/tools/forensics/_tls-fixtures-classic.ts', import.meta.url).pathname;
const fail = (msg) => {
  throw new Error(msg);
};

// ---------- construction du pcap ----------
const u16 = (n) => [(n >> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function frame(dir, cport, seq, ack, flags, payload) {
  const CLIENT_IP = [10, 0, 0, 1];
  const SERVER_IP = [10, 0, 0, 2];
  const cMac = [0x02, 0, 0, 0, 0, 0x01];
  const sMac = [0x02, 0, 0, 0, 0, 0x02];
  const [srcMac, dstMac] = dir === 0 ? [cMac, sMac] : [sMac, cMac];
  const [srcIp, dstIp] = dir === 0 ? [CLIENT_IP, SERVER_IP] : [SERVER_IP, CLIENT_IP];
  const [sp, dp] = dir === 0 ? [cport, 443] : [443, cport];
  const eth = [...dstMac, ...srcMac, 0x08, 0x00];
  const ip = [0x45, 0, ...u16(40 + payload.length), 0, 0, 0x40, 0, 64, 6, 0, 0, ...srcIp, ...dstIp];
  const tcp = [
    ...u16(sp),
    ...u16(dp),
    ...u32(seq),
    ...u32(ack),
    0x50,
    flags,
    ...u16(65535),
    0,
    0,
    0,
    0,
  ];
  return Buffer.concat([Buffer.from([...eth, ...ip, ...tcp]), payload]);
}

function buildPcap(segments, cport) {
  const SYN = 0x02;
  const ACK = 0x10;
  const PSH = 0x08;
  const FIN = 0x01;
  const records = [];
  const base = segments[0].time;
  const t0 = Math.floor(Date.now() / 1000) - 60;
  let tick = 0; // µs, strictement croissant
  const emit = (buf, tUs) => {
    tick = Math.max(tick + 1, tUs);
    records.push({ sec: t0 + Math.floor(tick / 1e6), usec: tick % 1e6, buf });
  };
  let cSeq = 0x1a2b3c4d;
  let sSeq = 0x5e6f7a8b;
  const pre = -3000; // µs avant le premier segment
  emit(frame(0, cport, cSeq, 0, SYN, Buffer.alloc(0)), 1e6 + pre);
  cSeq += 1;
  emit(frame(1, cport, sSeq, cSeq, SYN | ACK, Buffer.alloc(0)), 1e6 + pre + 1000);
  sSeq += 1;
  emit(frame(0, cport, cSeq, sSeq, ACK, Buffer.alloc(0)), 1e6 + pre + 2000);
  let last = 0;
  for (const seg of segments) {
    const tUs = 1e6 + Math.round((seg.time - base) * 1000);
    last = tUs;
    for (let off = 0; off < seg.bytes.length; off += 1400) {
      const chunk = seg.bytes.subarray(off, off + 1400);
      if (seg.dir === 0) {
        emit(frame(0, cport, cSeq, sSeq, PSH | ACK, chunk), tUs);
        cSeq += chunk.length;
      } else {
        emit(frame(1, cport, sSeq, cSeq, PSH | ACK, chunk), tUs);
        sSeq += chunk.length;
      }
    }
  }
  emit(frame(0, cport, cSeq, sSeq, FIN | ACK, Buffer.alloc(0)), last + 1000);
  cSeq += 1;
  emit(frame(1, cport, sSeq, cSeq, FIN | ACK, Buffer.alloc(0)), last + 2000);
  sSeq += 1;
  emit(frame(0, cport, cSeq, sSeq, ACK, Buffer.alloc(0)), last + 3000);

  const gh = Buffer.alloc(24);
  gh.writeUInt32LE(0xa1b2c3d4, 0);
  gh.writeUInt16LE(2, 4);
  gh.writeUInt16LE(4, 6);
  gh.writeInt32LE(0, 8);
  gh.writeUInt32LE(0, 12);
  gh.writeUInt32LE(65535, 16);
  gh.writeUInt32LE(1, 20);
  const parts = [gh];
  for (const r of records) {
    const h = Buffer.alloc(16);
    h.writeUInt32LE(r.sec, 0);
    h.writeUInt32LE(r.usec, 4);
    h.writeUInt32LE(r.buf.length, 8);
    h.writeUInt32LE(r.buf.length, 12);
    parts.push(h, r.buf);
  }
  return { pcap: Buffer.concat(parts), count: records.length };
}

// ---------- primitives TLS 1.0 ----------
const hmac = (alg, key, data) => crypto.createHmac(alg, key).update(data).digest();
function pHash(alg, secret, seed, len) {
  const out = [];
  let a = seed;
  let n = 0;
  while (n < len) {
    a = hmac(alg, secret, a);
    const chunk = hmac(alg, secret, Buffer.concat([a, seed]));
    out.push(chunk);
    n += chunk.length;
  }
  return Buffer.concat(out).subarray(0, len);
}
function prf10(secret, label, seed, len) {
  const half = Math.ceil(secret.length / 2);
  const s1 = secret.subarray(0, half);
  const s2 = secret.subarray(secret.length - half);
  const ls = Buffer.concat([Buffer.from(label, 'latin1'), seed]);
  const m = pHash('md5', s1, ls, len);
  const s = pHash('sha1', s2, ls, len);
  return Buffer.from(m.map((x, i) => x ^ s[i]));
}
const be = (n, w) => {
  const b = Buffer.alloc(w);
  for (let i = w - 1, v = n; i >= 0; i--, v = Math.floor(v / 256)) b[i] = v & 255;
  return b;
};
const hs = (type, body) => Buffer.concat([Buffer.from([type]), be(body.length, 3), body]);
const rec = (type, body) => Buffer.concat([Buffer.from([type, 3, 1]), be(body.length, 2), body]);

function encryptRecord(type, content, macKey, encKey, iv, seq) {
  const mac = hmac(
    'sha1',
    macKey,
    Buffer.concat([be(seq, 8), Buffer.from([type, 3, 1]), be(content.length, 2), content]),
  );
  const plain = Buffer.concat([content, mac]);
  const padLen = (16 - ((plain.length + 1) % 16)) % 16;
  const padded = Buffer.concat([plain, Buffer.alloc(padLen + 1, padLen)]);
  const c = crypto.createCipheriv('aes-128-cbc', encKey, iv);
  c.setAutoPadding(false);
  const cipher = Buffer.concat([c.update(padded), c.final()]);
  return { record: rec(type, cipher), nextIv: cipher.subarray(cipher.length - 16) };
}

function verifyPcap(pcap) {
  const errs = [];
  if (pcap.readUInt32LE(0) !== 0xa1b2c3d4) errs.push('magic pcap');
  if (pcap.readUInt32LE(20) !== 1) errs.push('linktype != 1');
  const streams = [[], []];
  let off = 24;
  let n = 0;
  while (off < pcap.length) {
    const len = pcap.readUInt32LE(off + 8);
    const p = pcap.subarray(off + 16, off + 16 + len);
    off += 16 + len;
    n += 1;
    const dir = p[26] === 10 && p[29] === 1 ? 0 : 1;
    const data = p.subarray(54);
    if (data.length) streams[dir].push(data);
  }
  if (n <= 6) errs.push(`trop peu de paquets (${n})`);
  const walk = (buf) => {
    const recs = [];
    for (let i = 0; i + 5 <= buf.length;) {
      const l = buf.readUInt16BE(i + 3);
      recs.push({ type: buf[i], first: buf[i + 5], end: i + 5 + l });
      i += 5 + l;
    }
    return recs;
  };
  const c2s = walk(Buffer.concat(streams[0]));
  const s2c = walk(Buffer.concat(streams[1]));
  if (!s2c.some((r) => r.type === 0x17)) errs.push('aucun ApplicationData serveur');
  if (!c2s.some((r) => r.type === 0x16 && r.first === 0x10)) errs.push('pas de ClientKeyExchange');
  if (!c2s.some((r) => r.type === 0x16 && r.first === 1)) errs.push('pas de ClientHello');
  if (pcap.includes(Buffer.from(FLAG))) errs.push('flag en clair dans le pcap');
  if (errs.length) fail('auto-vérification pcap : ' + errs.join('; '));
  return n;
}

function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'ftf-tlsc-'));
  let keyPem;
  let certDer;
  try {
    const keyPath = join(tmp, 'key.pem');
    const certPath = join(tmp, 'cert.pem');
    execFileSync('openssl', ['genrsa', '-traditional', '-out', keyPath, '512'], { stdio: 'pipe' });
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-new',
        '-key',
        keyPath,
        '-out',
        certPath,
        '-days',
        '2',
        '-subj',
        '/CN=flag.ctf',
        '-sha256',
      ],
      { stdio: 'pipe' },
    );
    keyPem = readFileSync(keyPath, 'utf8');
    certDer = new crypto.X509Certificate(readFileSync(certPath, 'utf8')).raw;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (!keyPem.includes('BEGIN RSA PRIVATE KEY')) fail('clé non PKCS#1');
  const priv = crypto.createPrivateKey(keyPem);
  const pub = crypto.createPublicKey(priv);

  const rnd = (n) => crypto.randomBytes(n);
  const gmt = () => be(Math.floor(Date.now() / 1000), 4);
  const clientRandom = Buffer.concat([gmt(), rnd(28)]);
  const serverRandom = Buffer.concat([gmt(), rnd(28)]);
  const premaster = Buffer.concat([Buffer.from([3, 1]), rnd(46)]);
  const master = prf10(premaster, 'master secret', Buffer.concat([clientRandom, serverRandom]), 48);
  const kb = prf10(master, 'key expansion', Buffer.concat([serverRandom, clientRandom]), 104);
  const cMac = kb.subarray(0, 20);
  const sMac = kb.subarray(20, 40);
  const cKey = kb.subarray(40, 56);
  const sKey = kb.subarray(56, 72);
  const cIv = kb.subarray(72, 88);
  const sIv = kb.subarray(88, 104);

  const clientHello = hs(
    1,
    Buffer.concat([
      Buffer.from([3, 1]),
      clientRandom,
      Buffer.from([0]),
      be(2, 2),
      Buffer.from([0, 0x2f]),
      Buffer.from([1, 0]),
    ]),
  );
  const sid = rnd(32);
  const serverHello = hs(
    2,
    Buffer.concat([
      Buffer.from([3, 1]),
      serverRandom,
      Buffer.from([32]),
      sid,
      Buffer.from([0, 0x2f, 0]),
    ]),
  );
  const certBody = Buffer.concat([be(certDer.length + 3, 3), be(certDer.length, 3), certDer]);
  const certificate = hs(11, certBody);
  const helloDone = hs(14, Buffer.alloc(0));
  const encPm = crypto.publicEncrypt(
    { key: pub, padding: crypto.constants.RSA_PKCS1_PADDING },
    premaster,
  );
  const cke = hs(16, Buffer.concat([be(encPm.length, 2), encPm]));

  const hm1 = Buffer.concat([clientHello, serverHello, certificate, helloDone, cke]);
  const digest = (hm) =>
    Buffer.concat([
      crypto.createHash('md5').update(hm).digest(),
      crypto.createHash('sha1').update(hm).digest(),
    ]);
  const cFin = hs(20, prf10(master, 'client finished', digest(hm1), 12));
  const hm2 = Buffer.concat([hm1, cFin]);
  const sFin = hs(20, prf10(master, 'server finished', digest(hm2), 12));

  const cFinEnc = encryptRecord(22, cFin, cMac, cKey, cIv, 0);
  const sFinEnc = encryptRecord(22, sFin, sMac, sKey, sIv, 0);
  const app = Buffer.from(
    `HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\n${FLAG}\r\n`,
    'latin1',
  );
  const appEnc = encryptRecord(23, app, sMac, sKey, sFinEnc.nextIv, 1);

  const ccs = rec(20, Buffer.from([1]));
  const segments = [
    { dir: 0, time: 0, bytes: rec(22, clientHello) },
    {
      dir: 1,
      time: 5,
      bytes: Buffer.concat([rec(22, serverHello), rec(22, certificate), rec(22, helloDone)]),
    },
    { dir: 0, time: 10, bytes: Buffer.concat([rec(22, cke), ccs, cFinEnc.record]) },
    { dir: 1, time: 15, bytes: Buffer.concat([ccs, sFinEnc.record]) },
    { dir: 1, time: 20, bytes: appEnc.record },
  ];
  const cport = 49152 + Math.floor(Math.random() * 10000);
  const { pcap, count } = buildPcap(segments, cport);
  const n = verifyPcap(pcap);
  if (n !== count) fail('compte de paquets incohérent');

  const ts = `// Généré par scripts/gen-tls-classic-fixture.mjs — NE PAS éditer. Clé de TEST, faux flag, 100% maison.
export const TLS_CLASSIC_PCAP_B64 = '${pcap.toString('base64')}';
export const TLS_CLASSIC_KEY_DER_B64 = '${keyPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')}';
export function tlsClassicKeyDer(): Uint8Array {
  const bin = atob(TLS_CLASSIC_KEY_DER_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const TLS_CLASSIC_FLAG = '${FLAG}';
export const TLS_CLASSIC_CLIENT_RANDOM_HEX = '${clientRandom.toString('hex')}';
export const TLS_CLASSIC_MASTER_SECRET_HEX = '${master.toString('hex')}';
export function tlsClassicPcap(): Uint8Array {
  const bin = atob(TLS_CLASSIC_PCAP_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
`;
  writeFileSync(OUT, ts);
  console.log(
    `paquets: ${count}\nflag: ${FLAG}\nmaster_secret: ${master.toString('hex').slice(0, 16)}…`,
  );
}

try {
  main();
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
}
