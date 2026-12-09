// Fixtures for the frame analyzer: home-made frames, built here with this script's own checksum
// and CRC code (Node's zlib.crc32), independent of the analyzer's. Some bytes are then masked
// ("??") the way a "damaged transmission" challenge shows them. No real challenge data.
//   src/tools/forensics/_frame-fixtures.ts   the hex texts + what the analyzer must find
//   public/samples/frames-vlan-icmpv6.pcap   the clean VLAN/IPv6/ICMPv6 exchange as a capture
// Run: node scripts/gen-frame-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const mac = (s) => s.split(':').map((x) => parseInt(x, 16));
const ip4 = (s) => s.split('.').map(Number);
const ascii = (s) => [...Buffer.from(s, 'latin1')];
function ip6(s) {
  const [h, t] = s.split('::');
  const hg = h ? h.split(':') : [];
  const tg = t !== undefined && t ? t.split(':') : [];
  const g = [...hg, ...Array(8 - hg.length - tg.length).fill('0'), ...tg];
  return g.flatMap((x) => u16(parseInt(x, 16)));
}

/** RFC 1071 Internet checksum. */
function inet(bytes) {
  let s = 0;
  for (let i = 0; i < bytes.length; i += 2) s += (bytes[i] << 8) | (bytes[i + 1] ?? 0);
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return ~s & 0xffff;
}

function ipv4(src, dst, proto, payload, { ttl = 64, id = 0x2a2a } = {}) {
  const h = [
    0x45,
    0,
    ...u16(20 + payload.length),
    ...u16(id),
    0x40,
    0,
    ttl,
    proto,
    0,
    0,
    ...ip4(src),
    ...ip4(dst),
  ];
  const ck = inet(h);
  h[10] = ck >> 8;
  h[11] = ck & 0xff;
  return [...h, ...payload];
}
function ipv6(src, dst, nh, payload, hl = 64) {
  return [0x60, 0, 0, 0, ...u16(payload.length), nh, hl, ...ip6(src), ...ip6(dst), ...payload];
}
function pseudo4(src, dst, proto, len) {
  return [...ip4(src), ...ip4(dst), 0, proto, ...u16(len)];
}
function pseudo6(src, dst, nh, len) {
  return [...ip6(src), ...ip6(dst), ...u32(len), 0, 0, 0, nh];
}
function withCk(seg, at, pseudo = []) {
  const s = [...seg];
  s[at] = 0;
  s[at + 1] = 0;
  const ck = inet([...pseudo, ...s]);
  s[at] = ck >> 8;
  s[at + 1] = ck & 0xff;
  return s;
}
function icmp6Echo(src, dst, type, id, seq, data) {
  const m = [type, 0, 0, 0, ...u16(id), ...u16(seq), ...data];
  return withCk(m, 2, pseudo6(src, dst, 58, m.length));
}
function icmp4Echo(type, id, seq, data) {
  return withCk([type, 0, 0, 0, ...u16(id), ...u16(seq), ...data], 2);
}
function udp(src, dst, sp, dp, data, v6 = false) {
  const m = [...u16(sp), ...u16(dp), ...u16(8 + data.length), 0, 0, ...data];
  return withCk(m, 6, v6 ? pseudo6(src, dst, 17, m.length) : pseudo4(src, dst, 17, m.length));
}
function tcp(src, dst, sp, dp, seq, flags, data, v6 = false) {
  const m = [
    ...u16(sp),
    ...u16(dp),
    ...u32(seq),
    ...u32(0),
    0x50,
    flags,
    ...u16(0xfaf0),
    0,
    0,
    0,
    0,
    ...data,
  ];
  return withCk(m, 16, v6 ? pseudo6(src, dst, 6, m.length) : pseudo4(src, dst, 6, m.length));
}
const eth = (dst, src, et, payload, tags = []) => [
  ...mac(dst),
  ...mac(src),
  ...tags.flatMap(([tpid, tci]) => [...u16(tpid), ...u16(tci)]),
  ...u16(et),
  ...payload,
];
function fcs(frame) {
  const c = crc32(Buffer.from(frame)) >>> 0;
  return [...frame, c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24];
}

const hex = (bytes, masked = []) =>
  bytes.map((b, i) => (masked.includes(i) ? '??' : b.toString(16).padStart(2, '0'))).join(' ');
const hexOf = (b, offs) => offs.map((o) => b[o].toString(16).padStart(2, '0')).join('');

// ---------- 1. VLAN 100 + IPv6 + ICMPv6 echo request / reply, with FCS ----------

const M1 = '02:00:00:00:0a:01';
const M2 = '02:00:00:00:0b:02';
const A6 = '2002:c000:203::1';
const B6 = '2001:db8:100::2';
const DATA = ascii('ftf_frame_demo!');
const req6 = fcs(
  eth(M2, M1, 0x86dd, ipv6(A6, B6, 58, icmp6Echo(A6, B6, 128, 0x4242, 7, DATA)), [[0x8100, 100]]),
);
const rep6 = fcs(
  eth(M1, M2, 0x86dd, ipv6(B6, A6, 58, icmp6Echo(B6, A6, 129, 0x4242, 7, DATA)), [[0x8100, 100]]),
);
// IPv6 header at 18: hop limit 25, source address 26..41 (6to4 IPv4 part 28..31).
// Reply: TPID 12-13, Next Header 24, ICMPv6 type 58, a data byte 69.
const mask1 = [25, 28, 29];
const mask2 = [12, 13, 24, 58, 69];
const vlan = {
  text: `${hex(req6, mask1)}\n\n${hex(rep6, mask2)}`,
  flag: hexOf(req6, mask1) + hexOf(rep6, mask2),
  ckReq: (req6[60] << 8) | req6[61],
  ckRep: (rep6[60] << 8) | rep6[61],
};

// ---------- 2. IPv4 ICMP echo pair: the request's checksum is altered ----------

const V4A = '192.0.2.10';
const V4B = '198.51.100.20';
const MA = '02:00:00:00:00:aa';
const MB = '02:00:00:00:00:bb';
const ping = ascii('ftf_ping_data');
const req4 = eth(MB, MA, 0x0800, ipv4(V4A, V4B, 1, icmp4Echo(8, 0x0101, 1, ping)));
const rep4 = eth(MA, MB, 0x0800, ipv4(V4B, V4A, 1, icmp4Echo(0, 0x0101, 1, ping), { ttl: 63 }));
const good4 = (req4[36] << 8) | req4[37];
const bad4 = [...req4];
bad4[36] ^= 0x13;
bad4[37] ^= 0x37;
const altered = {
  text: `${hex(bad4)}\n\n${hex(rep4)}`,
  stored: (bad4[36] << 8) | bad4[37],
  expected: good4,
};

// ---------- 3. IPv4 echo pair, reply Type masked: the delta proves 0 ----------

const delta4 = { text: `${hex(req4)}\n\n${hex(rep4, [34])}` };

// ---------- 4. Pseudo-header checksums: TCP/UDP over IPv4 and IPv6 ----------

const S4 = '10.1.2.3';
const D4 = '10.9.8.7';
const S6 = 'fd00::10';
const D6 = 'fd00::20';
const tcp4 = eth(MB, MA, 0x0800, ipv4(S4, D4, 6, tcp(S4, D4, 51000, 80, 0x01020304, 0x02, [])));
const udp4 = eth(MB, MA, 0x0800, ipv4(S4, D4, 17, udp(S4, D4, 5353, 53, ascii('ftf_udp4'))));
const udp6 = eth(
  MB,
  MA,
  0x86dd,
  ipv6(S6, D6, 17, udp(S6, D6, 4000, 4001, ascii('ftf_udp6'), true)),
);
const tcp6 = eth(
  MB,
  MA,
  0x86dd,
  ipv6(S6, D6, 6, tcp(S6, D6, 4002, 443, 7, 0x18, ascii('ftf_tcp6'), true)),
);
// A UDP/IPv4 payload byte masked: only the UDP checksum (with its pseudo-header) can give it.
const udp4Masked = 14 + 20 + 8 + 4;
const pseudo = {
  text: [tcp4, udp4, udp6, tcp6].map((f) => hex(f)).join('\n\n'),
  masked: `${hex(udp4, [udp4Masked])}`,
  maskedValue: udp4[udp4Masked],
};

// ---------- 5. 6to4: the IPv4 address seen in one frame completes a 2002::/16 address ----------

const SIX = '2002:c000:203::1';
const v4frame = eth(
  MB,
  MA,
  0x0800,
  ipv4('192.0.2.3', '198.51.100.7', 17, udp('192.0.2.3', '198.51.100.7', 1234, 53, ascii('ftf_q'))),
);
const v6frame = eth(
  MB,
  MA,
  0x86dd,
  ipv6(SIX, '2001:db8::7', 17, udp(SIX, '2001:db8::7', 1234, 53, ascii('ftf_q'), true)),
);
// IPv6 source at 14+8 = 22; its IPv4 part is 24..27; mask the last byte (0x03).
const sixToFour = { text: `${hex(v4frame)}\n\n${hex(v6frame, [27])}` };

// ---------- 6. QinQ: 802.1ad outer tag (TPID masked) + 802.1Q inner tag ----------

const qinq = eth(
  MB,
  MA,
  0x0800,
  ipv4('10.0.0.1', '10.0.0.2', 1, icmp4Echo(8, 9, 9, ascii('ftf_qinq'))),
  [
    [0x88a8, 10],
    [0x8100, 20],
  ],
);
const qinqFix = { text: hex(qinq, [12, 13]) };

// ---------- 7. Field-by-field listing, Next Header masked ----------

const fieldFrame = ipv6(
  'fe80::1',
  'fe80::2',
  58,
  icmp6Echo('fe80::1', 'fe80::2', 128, 0x77, 1, ascii('ftf')),
);
const icmp = fieldFrame.slice(40);
const fieldsText = [
  'Version/TC/Flow: 60 00 00 00',
  `Payload Length: 0x${icmp.length.toString(16).padStart(4, '0')}`,
  'Next Header: ??',
  'Hop Limit: 0xff',
  'Source: fe80::1',
  'Destination: fe80::2',
  'Type: 0x80 (Echo Request)',
  'Code: 00',
  `Checksum: 0x${((icmp[2] << 8) | icmp[3]).toString(16).padStart(4, '0')}`,
  'Identifier: 0x0077',
  'Sequence: 0x0001',
  `Data: ${hex(icmp.slice(8)).replace(/ /g, '')}`,
].join('\n');

// ---------- write ----------

const ts = `// Generated by scripts/gen-frame-fixtures.mjs: do not edit. Home-made frames (no real challenge).
import type { Example } from '../../core/types';

export const FX = ${JSON.stringify(
  {
    vlan,
    altered,
    delta4,
    pseudo,
    sixToFour,
    qinq: qinqFix,
    fields: fieldsText,
  },
  null,
  2,
)};

export const FRAME_EXAMPLES: Example<{ fcs: 'auto' | 'present' | 'absent'; start: 'auto' | 'ethernet' | 'ip'; writeup: boolean }>[] = [
  {
    label: 'VLAN + IPv6 + ICMPv6 echo, masked bytes',
    input: FX.vlan.text,
    expect: FX.vlan.flag,
  },
  {
    label: 'Altered checksum',
    input: FX.altered.text,
    expect: 'ALTERED',
  },
  {
    label: 'QinQ, masked outer TPID',
    input: FX.qinq.text,
    expect: '802.1ad',
  },
  {
    label: 'Field by field',
    input: FX.fields,
    expect: '0x3a',
  },
];
`;
writeFileSync(new URL('../src/tools/forensics/_frame-fixtures.ts', import.meta.url), ts);

// The clean exchange as a libpcap file (Ethernet link, FCS kept: snaplen covers it).
const rec = (f, t) => [...u32le(t), ...u32le(0), ...u32le(f.length), ...u32le(f.length), ...f];
function u32le(n) {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24];
}
const pcap = [
  ...u32le(0xa1b2c3d4),
  0x02,
  0x00,
  0x04,
  0x00,
  ...u32le(0),
  ...u32le(0),
  ...u32le(65535),
  ...u32le(1),
  ...rec(req6, 1700000000),
  ...rec(rep6, 1700000001),
];
writeFileSync(
  new URL('../public/samples/frames-vlan-icmpv6.pcap', import.meta.url),
  Buffer.from(pcap),
);
console.log('flag', vlan.flag, 'ck', vlan.ckReq.toString(16), vlan.ckRep.toString(16));
