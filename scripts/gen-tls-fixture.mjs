// Génère un fixture TLS 1.0 / RSA-512 / AES128-SHA : vraie session OpenSSL capturée par un proxy TCP,
// reconstruite en pcap, + clé de TEST publique + keylog (oracle). 100 % maison, faux flag.
// Usage : node scripts/gen-tls-fixture.mjs   → écrit src/tools/forensics/_tls-fixtures.ts
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

const FLAG = 'FTF{tls10_rsa512_session_recovered}';
const OUT = new URL('../src/tools/forensics/_tls-fixtures.ts', import.meta.url).pathname;
const CIPHER = 'AES128-SHA@SECLEVEL=0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  throw new Error(msg);
};

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const children = [];
let proxy = null;
let tmp = null;
function cleanup() {
  for (const c of children) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* déjà mort */
    }
  }
  try {
    proxy?.close();
  } catch {
    /* déjà fermé */
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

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

// ---------- auto-vérification : relit le pcap ----------
function verifyPcap(pcap, keylog) {
  const errs = [];
  if (!/^CLIENT_RANDOM [0-9a-f]{64} [0-9a-f]{96}$/m.test(keylog))
    errs.push('keylog sans ligne CLIENT_RANDOM valide');
  if (pcap.readUInt32LE(0) !== 0xa1b2c3d4) errs.push('magic pcap');
  if (pcap.readUInt32LE(20) !== 1) errs.push('linktype != 1');
  const streams = [[], []];
  let off = 24;
  let n = 0;
  let prevTs = -1;
  const nextSeq = [null, null];
  while (off < pcap.length) {
    const ts = pcap.readUInt32LE(off) * 1e6 + pcap.readUInt32LE(off + 4);
    const len = pcap.readUInt32LE(off + 8);
    if (ts < prevTs) errs.push('horodatage décroissant');
    prevTs = ts;
    const p = pcap.subarray(off + 16, off + 16 + len);
    off += 16 + len;
    n += 1;
    const dir = p[26] === 10 && p[29] === 1 ? 0 : 1; // src 10.0.0.1 → client
    const tcp = p.subarray(34);
    const flags = tcp[13];
    const seq = tcp.readUInt32BE(4);
    const data = tcp.subarray(20);
    if (data.length) {
      if (nextSeq[dir] !== null && seq !== nextSeq[dir]) errs.push(`seq incohérent dir ${dir}`);
      streams[dir].push(data);
    }
    nextSeq[dir] = (seq + data.length + (flags & 3 ? 1 : 0)) >>> 0;
  }
  if (off !== pcap.length) errs.push('pcap tronqué');
  if (n <= 8) errs.push(`trop peu de paquets (${n})`);
  const walk = (buf) => {
    const recs = [];
    for (let i = 0; i + 5 <= buf.length;) {
      const l = buf.readUInt16BE(i + 3);
      recs.push({ type: buf[i], first: buf[i + 5], body: buf.subarray(i + 5, i + 5 + l) });
      i += 5 + l;
    }
    return recs;
  };
  const s2c = walk(Buffer.concat(streams[1]));
  const c2s = walk(Buffer.concat(streams[0]));
  if (!s2c.some((r) => r.type === 0x17)) errs.push('aucun ApplicationData serveur→client');
  const iSH = s2c.findIndex((r) => r.type === 0x16 && r.first === 2);
  if (iSH < 0) errs.push('pas de ServerHello');
  if (!c2s.some((r) => r.type === 0x16 && r.first === 1)) errs.push('pas de ClientHello');
  if (!c2s.some((r) => r.type === 0x16 && r.first === 0x10)) errs.push('pas de ClientKeyExchange');
  if (Buffer.concat(streams[1]).includes(FLAG)) errs.push('flag en clair dans le pcap');
  if (errs.length) fail('auto-vérification pcap : ' + errs.join('; '));
  return n;
}

async function main() {
  tmp = mkdtempSync(join(tmpdir(), 'ftf-tls-'));
  const keyPath = join(tmp, 'key.pem');
  const certPath = join(tmp, 'cert.pem');
  const keylogPath = join(tmp, 'keylog.txt');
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
  const keyPem = readFileSync(keyPath, 'utf8');
  const certPem = readFileSync(certPath, 'utf8');
  if (!keyPem.includes('BEGIN RSA PRIVATE KEY')) fail('clé non PKCS#1');

  const portB = await freePort();
  const server = spawn(
    'openssl',
    [
      's_server',
      '-accept',
      String(portB),
      '-cert',
      certPath,
      '-key',
      keyPath,
      '-tls1',
      '-cipher',
      CIPHER,
      '-quiet',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  children.push(server);
  let serverErr = '';
  server.stderr.on('data', (d) => (serverErr += d));
  server.stdout.on('data', () => {});
  server.stdin.on('error', () => {});
  server.stdin.write(`HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\n${FLAG}\r\n`);
  await sleep(700);
  if (server.exitCode !== null) fail('s_server a quitté : ' + serverErr);

  const segments = [];
  const t0 = performance.now();
  proxy = net.createServer((cs) => {
    const ss = net.connect(portB, '127.0.0.1');
    cs.on('data', (b) => {
      segments.push({ dir: 0, bytes: Buffer.from(b), time: performance.now() - t0 });
      ss.write(b);
    });
    ss.on('data', (b) => {
      segments.push({ dir: 1, bytes: Buffer.from(b), time: performance.now() - t0 });
      cs.write(b);
    });
    cs.on('close', () => ss.destroy());
    ss.on('close', () => cs.destroy());
    cs.on('error', () => ss.destroy());
    ss.on('error', () => cs.destroy());
  });
  const portA = await new Promise((res, rej) => {
    proxy.once('error', rej);
    proxy.listen(0, '127.0.0.1', () => res(proxy.address().port));
  });

  const client = spawn(
    'openssl',
    [
      's_client',
      '-connect',
      `127.0.0.1:${portA}`,
      '-tls1',
      '-cipher',
      CIPHER,
      '-quiet',
      '-keylogfile',
      keylogPath,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  children.push(client);
  let out = '';
  let cerr = '';
  client.stdout.on('data', (d) => (out += d));
  client.stderr.on('data', (d) => (cerr += d));
  client.stdin.on('error', () => {});
  await sleep(800);
  client.stdin.write('GET / HTTP/1.0\r\n\r\n');
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && !out.includes(FLAG)) await sleep(100);
  await sleep(500);
  client.kill('SIGKILL');
  server.kill('SIGKILL');
  proxy.close();
  if (!out.includes(FLAG))
    fail(`flag absent de la sortie s_client. stdout=${out} stderr=${cerr} server=${serverErr}`);
  if (!segments.length) fail('aucun segment capturé');

  const keylog = readFileSync(keylogPath, 'utf8');
  const m = keylog.match(/^CLIENT_RANDOM ([0-9a-f]{64}) ([0-9a-f]{96})$/m);
  if (!m) fail('keylog sans CLIENT_RANDOM : ' + keylog);

  const cport = 49152 + Math.floor(Math.random() * 10000);
  const { pcap, count } = buildPcap(segments, cport);
  const n = verifyPcap(pcap, keylog);
  if (n !== count) fail('compte de paquets incohérent');

  const ts = `// Généré par scripts/gen-tls-fixture.mjs — NE PAS éditer à la main. Clé de TEST publique, faux flag, 100% maison.
export const TLS_RSA512_PCAP_B64 = '${pcap.toString('base64')}';
export const TLS_RSA512_KEY_DER_B64 = '${keyPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')}';
export const TLS_RSA512_CERT_PEM = \`${certPem}\`;
export function tlsRsa512KeyDer(): Uint8Array {
  const bin = atob(TLS_RSA512_KEY_DER_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const TLS_RSA512_FLAG = '${FLAG}';
export const TLS_RSA512_CLIENT_RANDOM_HEX = '${m[1]}';
export const TLS_RSA512_MASTER_SECRET_HEX = '${m[2]}';
export function tlsRsa512Pcap(): Uint8Array {
  const bin = atob(TLS_RSA512_PCAP_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
`;
  writeFileSync(OUT, ts);
  console.log(
    `paquets: ${count}\ntaille pcap: ${pcap.length} octets\nflag: ${FLAG}\nmaster_secret: présent (${m[2].slice(0, 16)}…)`,
  );
}

try {
  await main();
  cleanup();
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  cleanup();
  process.exit(1);
}
