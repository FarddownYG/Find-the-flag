// Sample capture for the NTLM hash extractor. Home-made, deterministic. The NetNTLMv2 response is
// computed here (MD4 + HMAC-MD5, an independent implementation) from a known password, so the test
// can re-derive the NTProofStr and confirm the extracted hashcat 5600 line is crackable. No real
// capture, no real account.
//   ntlm-smb.pcap  Ethernet/IPv4/TCP port 445: an NTLMSSP challenge (type 2) then an
//                  authenticate (type 3). user "jdoe", domain "CORP", password "Passw0rd!"
// Run: node scripts/gen-samples-ntlm.mjs
import { writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const USER = 'jdoe';
const DOMAIN = 'CORP';
const PASSWORD = 'Passw0rd!';
const CHALLENGE = Buffer.from('1122334455667788', 'hex');
const CLIENT_CHALLENGE = Buffer.from('aabbccddeeff0011', 'hex');

// ---- MD4 (RFC 1320) ----
function md4(input) {
  const msg = Uint8Array.from(input);
  const rol = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;
  const bitLen = msg.length * 8;
  const withPad = (((msg.length + 8) >> 6) << 6) + 64;
  const b = new Uint8Array(withPad);
  b.set(msg);
  b[msg.length] = 0x80;
  const dv = new DataView(b.buffer);
  dv.setUint32(withPad - 8, bitLen >>> 0, true);
  dv.setUint32(withPad - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const F = (x, y, z) => (x & y) | (~x & z);
  const G = (x, y, z) => (x & y) | (x & z) | (y & z);
  const H = (x, y, z) => x ^ y ^ z;
  for (let i = 0; i < withPad; i += 64) {
    const x = [];
    for (let j = 0; j < 16; j++) x.push(dv.getUint32(i + j * 4, true));
    let [a, bb, c, d] = [a0, b0, c0, d0];
    const r1 = [3, 7, 11, 19];
    for (let j = 0; j < 16; j++) {
      const k = j;
      const s = r1[j % 4];
      if (j % 4 === 0) a = rol((a + F(bb, c, d) + x[k]) >>> 0, s);
      else if (j % 4 === 1) d = rol((d + F(a, bb, c) + x[k]) >>> 0, s);
      else if (j % 4 === 2) c = rol((c + F(d, a, bb) + x[k]) >>> 0, s);
      else bb = rol((bb + F(c, d, a) + x[k]) >>> 0, s);
    }
    const r2 = [3, 5, 9, 13];
    const o2 = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
    for (let j = 0; j < 16; j++) {
      const k = o2[j];
      const s = r2[j % 4];
      if (j % 4 === 0) a = rol((a + G(bb, c, d) + x[k] + 0x5a827999) >>> 0, s);
      else if (j % 4 === 1) d = rol((d + G(a, bb, c) + x[k] + 0x5a827999) >>> 0, s);
      else if (j % 4 === 2) c = rol((c + G(d, a, bb) + x[k] + 0x5a827999) >>> 0, s);
      else bb = rol((bb + G(c, d, a) + x[k] + 0x5a827999) >>> 0, s);
    }
    const r3 = [3, 9, 11, 15];
    const o3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
    for (let j = 0; j < 16; j++) {
      const k = o3[j];
      const s = r3[j % 4];
      if (j % 4 === 0) a = rol((a + H(bb, c, d) + x[k] + 0x6ed9eba1) >>> 0, s);
      else if (j % 4 === 1) d = rol((d + H(a, bb, c) + x[k] + 0x6ed9eba1) >>> 0, s);
      else if (j % 4 === 2) c = rol((c + H(d, a, bb) + x[k] + 0x6ed9eba1) >>> 0, s);
      else bb = rol((bb + H(c, d, a) + x[k] + 0x6ed9eba1) >>> 0, s);
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + bb) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = Buffer.alloc(16);
  out.writeUInt32LE(a0, 0);
  out.writeUInt32LE(b0, 4);
  out.writeUInt32LE(c0, 8);
  out.writeUInt32LE(d0, 12);
  return out;
}

const utf16le = (s) => Buffer.from(s, 'utf16le');
const ntHash = md4(utf16le(PASSWORD));
const ntlmv2Hash = createHmac('md5', ntHash)
  .update(utf16le(USER.toUpperCase() + DOMAIN))
  .digest();

// NTLMv2 blob (temp): 0x01 0x01, reserved, timestamp, client challenge, reserved, target info, reserved.
const targetInfo = Buffer.concat([
  Buffer.from([0x02, 0x00, 0x08, 0x00]),
  Buffer.from('CORP', 'utf16le'), // NetBIOS domain
  Buffer.from([0x00, 0x00, 0x00, 0x00]), // AV EOL
]);
const blob = Buffer.concat([
  Buffer.from([0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  Buffer.from('0018b4a9a2d0da01', 'hex'), // timestamp
  CLIENT_CHALLENGE,
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  targetInfo,
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
]);
const ntProof = createHmac('md5', ntlmv2Hash)
  .update(Buffer.concat([CHALLENGE, blob]))
  .digest();
const ntResponse = Buffer.concat([ntProof, blob]);

// ---- NTLMSSP messages ----
const SIG = Buffer.from('NTLMSSP\0', 'latin1');
const type2 = Buffer.concat([
  SIG,
  Buffer.from([2, 0, 0, 0]),
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), // target name buffer (empty)
  Buffer.from([0x05, 0x82, 0x89, 0x02]), // negotiate flags (unicode)
  CHALLENGE,
  Buffer.alloc(8), // reserved
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x30, 0x00, 0x00, 0x00]), // target info buffer
]);
function buf(len, off) {
  const b = Buffer.alloc(8);
  b.writeUInt16LE(len, 0);
  b.writeUInt16LE(len, 2);
  b.writeUInt32LE(off, 4);
  return b;
}
const uUser = utf16le(USER);
const uDom = utf16le(DOMAIN);
// Layout after the 64-byte fixed header: domain, user, then LM(0) and NT response.
const headerLen = 64;
const domOff = headerLen;
const userOff = domOff + uDom.length;
const lmOff = userOff + uUser.length;
const ntOff = lmOff + 24;
const type3 = Buffer.concat(
  [
    SIG,
    Buffer.from([3, 0, 0, 0]),
    buf(24, lmOff), // LM response
    buf(ntResponse.length, ntOff), // NT response
    buf(uDom.length, domOff), // domain
    buf(uUser.length, userOff), // user
    buf(0, headerLen), // workstation
    buf(0, headerLen), // session key
    Buffer.from([0x05, 0x82, 0x89, 0x02]),
    0,
    0,
    0,
    0, // flags + nothing
  ].map((p) => (Buffer.isBuffer(p) ? p : Buffer.from([p]))),
);
const type3full = Buffer.concat([
  type3.subarray(0, headerLen),
  uDom,
  uUser,
  Buffer.alloc(24),
  ntResponse,
]);

// Wrap each in a tiny SMB2-looking header so it reads like a real stream.
const smb2 = (payload) =>
  Buffer.concat([Buffer.from([0xfe, 0x53, 0x4d, 0x42]), Buffer.alloc(60), payload]);

// ---- Ethernet / IPv4 / TCP ----
const MACS = Buffer.from([0x02, 0, 0, 0, 0, 1]);
const MACC = Buffer.from([0x02, 0, 0, 0, 0, 2]);
const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const u32 = (n) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
const ip = (s) => Buffer.from(s.split('.').map(Number));
function inet(b) {
  let s = 0;
  for (let i = 0; i < b.length; i += 2) s += (b[i] << 8) | (b[i + 1] ?? 0);
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return ~s & 0xffff;
}
function frame(fromServer, seq, ack, payload, flags = 0x18) {
  const src = fromServer ? '10.0.0.1' : '10.0.0.2';
  const dst = fromServer ? '10.0.0.2' : '10.0.0.1';
  const sp = fromServer ? 445 : 50000;
  const dp = fromServer ? 50000 : 445;
  const tcp = Buffer.concat([
    u16(sp),
    u16(dp),
    u32(seq),
    u32(ack),
    Buffer.from([0x50, flags]),
    u16(0xffff),
    Buffer.alloc(4),
    payload,
  ]);
  const ph = Buffer.concat([ip(src), ip(dst), Buffer.from([0, 6]), u16(tcp.length)]);
  tcp.writeUInt16BE(inet(Buffer.concat([ph, tcp])), 16);
  const ipHdr = Buffer.concat([
    Buffer.from([0x45, 0]),
    u16(20 + tcp.length),
    u16(0x1000),
    Buffer.from([0x40, 0, 64, 6, 0, 0]),
    ip(src),
    ip(dst),
  ]);
  ipHdr.writeUInt16BE(inet(ipHdr), 10);
  const dstMac = fromServer ? MACC : MACS;
  const srcMac = fromServer ? MACS : MACC;
  return Buffer.concat([dstMac, srcMac, Buffer.from([8, 0]), ipHdr, tcp]);
}
// SYN, SYN-ACK, ACK, then the two NTLM messages.
const frames = [];
let cs = 1000,
  ss = 2000;
frames.push(frame(false, cs, 0, Buffer.alloc(0), 0x02));
cs++;
frames.push(frame(true, ss, cs, Buffer.alloc(0), 0x12));
ss++;
frames.push(frame(false, cs, ss, Buffer.alloc(0), 0x10));
const p2 = smb2(type2);
frames.push(frame(true, ss, cs, p2));
ss += p2.length;
const p3 = smb2(type3full);
frames.push(frame(false, cs, ss, p3));

function pcap(fr) {
  const le = (n) => Buffer.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24]);
  const head = Buffer.concat([
    le(0xa1b2c3d4),
    Buffer.from([2, 0, 4, 0]),
    le(0),
    le(0),
    le(65535),
    le(1),
  ]);
  return Buffer.concat([
    head,
    ...fr.map((f, i) => Buffer.concat([le(1700000000 + i), le(0), le(f.length), le(f.length), f])),
  ]);
}
writeFileSync(new URL('../public/samples/ntlm-smb.pcap', import.meta.url), pcap(frames));
writeFileSync(
  new URL('../src/tools/forensics/_ntlm-fixtures.ts', import.meta.url),
  `// Generated by scripts/gen-samples-ntlm.mjs: do not edit.
export const NTLM_FIXTURE = ${JSON.stringify(
    {
      user: USER,
      domain: DOMAIN,
      password: PASSWORD,
      challenge: CHALLENGE.toString('hex'),
      ntProof: ntProof.toString('hex'),
      blob: blob.toString('hex'),
    },
    null,
    2,
  )};
`,
);
console.log('user', USER, 'ntProof', ntProof.toString('hex'));
