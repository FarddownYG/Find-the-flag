// Sample capture for the covert-channel finder. Deterministic, home-made.
//   covert-headers.pcap  Ethernet/IPv4:
//     10.0.0.5 → 10.0.0.9 ICMP   IP Identification low byte spells ftf{ip_id_covert} (high byte varies)
//     10.0.0.6 → 10.0.0.9 UDP    TTL 64 / 65 = bits of ftf{ttl_bits}
//     10.0.0.7 → 10.0.0.9 UDP    50 ms / 200 ms gaps = bits of ftf{t1m1ng}
//     10.0.0.8 → 10.0.0.9 TCP    SYN to 7000, 8000, 9000 then 22 (port knocking)
//     10.0.0.2 → 93.184.216.34   ordinary TCP: counters only
// Run: node scripts/gen-samples-covert.mjs
import { writeFileSync } from 'node:fs';

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24];
const ip4 = (s) => s.split('.').map(Number);
const MAC = [2, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 2];

function inet(b) {
  let s = 0;
  for (let i = 0; i < b.length; i += 2) s += (b[i] << 8) | (b[i + 1] ?? 0);
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return ~s & 0xffff;
}
function frame(src, dst, proto, l4, { id, ttl = 64 }) {
  const h = [
    0x45,
    0,
    ...u16(20 + l4.length),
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
  const c = inet(h);
  h[10] = c >> 8;
  h[11] = c & 0xff;
  return [...MAC, 8, 0, ...h, ...l4];
}
const icmp = (seq) => {
  const m = [8, 0, 0, 0, 0, 1, ...u16(seq), 0x61, 0x62];
  const c = inet(m);
  m[2] = c >> 8;
  m[3] = c & 0xff;
  return m;
};
const udp = (sp, dp) => [...u16(sp), ...u16(dp), 0, 10, 0, 0, 0x7a, 0x7a]; // checksum 0: none
const tcp = (sp, dp, seq, flags) => [
  ...u16(sp),
  ...u16(dp),
  ...u32(seq),
  ...u32(0),
  0x50,
  flags,
  0xfa,
  0xf0,
  0,
  0,
  0,
  0,
];
const bits = (s) =>
  [...Buffer.from(s, 'latin1')].flatMap((c) => [7, 6, 5, 4, 3, 2, 1, 0].map((k) => (c >> k) & 1));

const recs = []; // [timeSeconds, bytes]
let t = 1700000000;
let noiseId = 0x1000;
let noiseSeq = 1000;
const noise = () => {
  recs.push([
    t,
    frame('10.0.0.2', '93.184.216.34', 6, tcp(50000, 443, noiseSeq, 0x10), { id: noiseId++ }),
  ]);
  noiseSeq += 100;
};
[...'ftf{ip_id_covert}'].forEach((c, i) => {
  t += 0.01;
  recs.push([
    t,
    frame('10.0.0.5', '10.0.0.9', 1, icmp(i + 1), {
      id: (((i * 37) & 0x7f) << 8) | c.charCodeAt(0),
    }),
  ]);
  noise();
});
bits('ftf{ttl_bits}').forEach((b, i) => {
  t += 0.01;
  recs.push([
    t,
    frame('10.0.0.6', '10.0.0.9', 17, udp(4000, 5000), { id: 0x2000 + i * 3, ttl: 64 + b }),
  ]);
});
// Timing: the first packet starts the clock, then one gap per bit.
t += 0.01;
recs.push([t, frame('10.0.0.7', '10.0.0.9', 17, udp(4001, 5001), { id: 0x3000, ttl: 64 })]);
bits('ftf{t1m1ng}').forEach((b, i) => {
  t += b ? 0.2 : 0.05;
  recs.push([t, frame('10.0.0.7', '10.0.0.9', 17, udp(4001, 5001), { id: 0x3001 + i, ttl: 64 })]);
});
[7000, 8000, 9000, 22].forEach((p, i) => {
  t += 0.3;
  recs.push([t, frame('10.0.0.8', '10.0.0.9', 6, tcp(40000 + i, p, 1, 0x02), { id: 0x4000 + i })]);
});

recs.sort((a, b) => a[0] - b[0]);
const out = [...le32(0xa1b2c3d4), 2, 0, 4, 0, ...le32(0), ...le32(0), ...le32(65535), ...le32(1)];
for (const [time, b] of recs) {
  const sec = Math.floor(time);
  const usec = Math.round((time - sec) * 1e6);
  out.push(...le32(sec), ...le32(usec), ...le32(b.length), ...le32(b.length), ...b);
}
writeFileSync(new URL('../public/samples/covert-headers.pcap', import.meta.url), Buffer.from(out));
console.log('packets', recs.length);
