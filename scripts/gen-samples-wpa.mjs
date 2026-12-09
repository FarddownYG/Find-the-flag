// Sample Wi-Fi captures for the WPA handshake extractor. Home-made, deterministic.
// The MIC and PMKID are computed here with Node's crypto (PBKDF2 / HMAC) — an independent
// implementation — from a known passphrase, so the test can re-derive them and confirm the
// extracted hc22000 line is a valid, crackable hash. No real capture, no real network.
//   wpa-handshake.pcap  link 105 (raw 802.11): beacon (SSID "ftflab") + WPA2 4-way handshake,
//                        passphrase "ftfwifi1" (the answer the generated hash cracks to)
//   wpa-pmkid.pcap       link 127 (radiotap): beacon + message 1 carrying an RSN PMKID
// Run: node scripts/gen-samples-wpa.mjs
import { writeFileSync } from 'node:fs';
import { pbkdf2Sync, createHmac } from 'node:crypto';

const PASSPHRASE = 'ftfwifi1';
const SSID = 'ftflab';
const AP = Buffer.from([0x02, 0x00, 0x00, 0xaa, 0xaa, 0x01]);
const STA = Buffer.from([0x02, 0x00, 0x00, 0xbb, 0xbb, 0x02]);
const ANONCE = Buffer.alloc(32, 0xa1);
const SNONCE = Buffer.alloc(32, 0x5e);

const pmk = pbkdf2Sync(PASSPHRASE, SSID, 4096, 32, 'sha1');

/** IEEE 802.11i PRF-512 with HMAC-SHA1. */
function prf512(key, label, data) {
  const out = [];
  for (let i = 0; i < 4; i++) {
    const h = createHmac('sha1', key);
    h.update(Buffer.concat([Buffer.from(label + '\0'), data, Buffer.from([i])]));
    out.push(h.digest());
  }
  return Buffer.concat(out).subarray(0, 64);
}
const min = (a, b) => (Buffer.compare(a, b) <= 0 ? a : b);
const max = (a, b) => (Buffer.compare(a, b) <= 0 ? b : a);
const ptkData = Buffer.concat([
  min(AP, STA),
  max(AP, STA),
  min(ANONCE, SNONCE),
  max(ANONCE, SNONCE),
]);
const ptk = prf512(pmk, 'Pairwise key expansion', ptkData);
const kck = ptk.subarray(0, 16);
const pmkid = createHmac('sha1', pmk)
  .update(Buffer.concat([Buffer.from('PMK Name'), AP, STA]))
  .digest()
  .subarray(0, 16);

const u16 = (n) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);

/** EAPOL-Key body. keyInfo per message; nonce; mic filled later; optional key data. */
function eapolKey(keyInfo, nonce, replay, keyData = Buffer.alloc(0)) {
  const kd = Buffer.concat([
    Buffer.from([2]), // RSN descriptor
    u16(keyInfo),
    u16(16), // key length
    Buffer.from([0, 0, 0, 0, 0, 0, 0, replay]), // replay counter
    nonce,
    Buffer.alloc(16), // key IV
    Buffer.alloc(8), // key RSC
    Buffer.alloc(8), // key ID
    Buffer.alloc(16), // MIC (zeroed)
    u16(keyData.length),
    keyData,
  ]);
  const body = Buffer.concat([Buffer.from([2, 3]), u16(kd.length), kd]); // 802.1X v2, type 3
  return body;
}
function setMic(body) {
  const mic = createHmac('sha1', kck).update(body).digest().subarray(0, 16);
  mic.copy(body, 4 + 77); // MIC field inside the EAPOL frame
  return body;
}

const SNAP = Buffer.from([0xaa, 0xaa, 3, 0, 0, 0, 0x88, 0x8e]);
/** Raw 802.11 QoS-less data frame carrying an EAPOL body. */
function dataFrame(fromDs, body) {
  const fc = Buffer.from([0x08, fromDs ? 0x02 : 0x01]);
  const dur = Buffer.from([0, 0]);
  const a1 = fromDs ? STA : AP;
  const a2 = fromDs ? AP : STA;
  const a3 = AP;
  const seq = Buffer.from([0, 0]);
  return Buffer.concat([fc, dur, a1, a2, a3, seq, SNAP, body]);
}

function beacon() {
  const fc = Buffer.from([0x80, 0x00]);
  const dur = Buffer.from([0, 0]);
  const fixed = Buffer.concat([Buffer.alloc(8), u16(100), u16(0x0411)]); // timestamp, interval, caps
  const ssidEl = Buffer.concat([Buffer.from([0, SSID.length]), Buffer.from(SSID, 'latin1')]);
  return Buffer.concat([fc, dur, STA, AP, AP, Buffer.from([0, 0]), fixed, ssidEl]);
}

const KI1 = 0x008a; // pairwise, ACK, key type
const KI2 = 0x010a; // pairwise, MIC
const KI3 = 0x01ca; // pairwise, install, ACK, MIC
const KI4 = 0x030a; // pairwise, MIC, secure

const m1 = dataFrame(true, eapolKey(KI1, ANONCE, 1));
const m2 = dataFrame(false, setMic(eapolKey(KI2, SNONCE, 1)));
const m3 = dataFrame(true, setMic(eapolKey(KI3, ANONCE, 2)));
const m4 = dataFrame(false, setMic(eapolKey(KI4, Buffer.alloc(32), 2)));

const rsnPmkid = Buffer.concat([Buffer.from([0xdd, 0x14, 0x00, 0x0f, 0xac, 0x04]), pmkid]);
const m1pmkid = dataFrame(true, eapolKey(KI1, ANONCE, 1, rsnPmkid));

function pcap(link, frames, radiotap = false) {
  const le = (n) => Buffer.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24]);
  const rt = Buffer.from([0, 0, 8, 0, 0, 0, 0, 0]); // minimal radiotap, length 8
  const head = Buffer.concat([
    le(0xa1b2c3d4),
    Buffer.from([2, 0, 4, 0]),
    le(0),
    le(0),
    le(65535),
    le(link),
  ]);
  const recs = frames.map((f, i) => {
    const body = radiotap ? Buffer.concat([rt, f]) : f;
    return Buffer.concat([le(1700000000 + i), le(0), le(body.length), le(body.length), body]);
  });
  return Buffer.concat([head, ...recs]);
}

writeFileSync(
  new URL('../public/samples/wpa-handshake.pcap', import.meta.url),
  pcap(105, [beacon(), m1, m2, m3, m4]),
);
writeFileSync(
  new URL('../public/samples/wpa-pmkid.pcap', import.meta.url),
  pcap(127, [beacon(), m1pmkid], true),
);

// Record the expected hashes so the test can re-derive them independently.
const hex = (b) => Buffer.from(b).toString('hex');
writeFileSync(
  new URL('../src/tools/forensics/_wpa-fixtures.ts', import.meta.url),
  `// Generated by scripts/gen-samples-wpa.mjs: do not edit.
export const WPA_FIXTURE = ${JSON.stringify(
    {
      passphrase: PASSPHRASE,
      ssid: SSID,
      ap: hex(AP),
      sta: hex(STA),
      anonce: hex(ANONCE),
      snonce: hex(SNONCE),
      micM2: hex(setMic(eapolKey(KI2, SNONCE, 1)).subarray(4 + 77, 4 + 93)),
      pmkid: hex(pmkid),
    },
    null,
    2,
  )};
`,
);
console.log('passphrase', PASSPHRASE, 'pmkid', hex(pmkid));
