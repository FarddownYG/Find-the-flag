/**
 * WPA/WPA2 handshake extraction from an 802.11 capture, to the hashcat 22000 ("hc22000") format
 * so the password can be recovered offline with a wordlist. Reads the EAPOL 4-way handshake
 * (ANonce from message 1 or 3, SNonce and MIC from message 2 or 4, the full EAPOL frame with the
 * MIC zeroed) and the PMKID from message 1 (RSN PMKID KDE). Beacons / probe responses give the
 * ESSID. Pure: no DOM, no I/O, never throws on short frames.
 *
 * This is a CTF / authorized-audit helper: it only reformats what is already in the capture into
 * the line a cracker reads; it does not crack anything or carry a wordlist.
 */
import { toHex, u16be, u16le } from '../../lib/bytes';
import { fmtMac } from './_pcap-addr';
import { readCapture, type RawPacket } from './_pcap-read';

const WLAN_LINKS = new Set([105, 127]);

interface Wlan {
  type: number;
  sub: number;
  protected: boolean;
  /** Transmitter / receiver / BSSID. */
  a1: string;
  a2: string;
  a3: string;
  toDs: boolean;
  fromDs: boolean;
  /** Offset and length of the frame body after the 802.11 header. */
  body: number;
}

/** 802.11 header after the radiotap header (if any). */
function wlan(raw: RawPacket): { b: Uint8Array; h: Wlan } | null {
  const b = raw.data;
  const off = raw.link === 127 ? (b.length >= 4 ? u16le(b, 2) : b.length) : 0;
  if (off + 24 > b.length) return null;
  const fc0 = b[off]!;
  const fc1 = b[off + 1]!;
  const type = (fc0 >> 2) & 3;
  const sub = fc0 >> 4;
  const toDs = (fc1 & 1) !== 0;
  const fromDs = (fc1 & 2) !== 0;
  let hdr = toDs && fromDs ? 30 : 24;
  if (type === 2 && sub & 8) hdr += 2; // QoS
  if (fc1 & 0x80) hdr += 4; // HT control
  return {
    b,
    h: {
      type,
      sub,
      protected: (fc1 & 0x40) !== 0,
      a1: fmtMac(b, off + 4),
      a2: fmtMac(b, off + 10),
      a3: fmtMac(b, off + 16),
      toDs,
      fromDs,
      body: off + hdr,
    },
  };
}

/** ESSID from a beacon / probe-response / association-request SSID element. */
function essidOf(b: Uint8Array, h: Wlan): { bssid: string; essid: string } | null {
  if (h.type !== 0) return null;
  let p = h.body;
  if (h.sub === 8 || h.sub === 5)
    p += 12; // fixed params before tagged list
  else if (h.sub === 0) p += 4;
  else if (h.sub === 2)
    p += 10; // reassociation request: + current AP address
  else if (h.sub !== 4) return null;
  while (p + 2 <= b.length) {
    const id = b[p]!;
    const len = b[p + 1]!;
    if (p + 2 + len > b.length) break;
    if (id === 0) {
      const name = b.subarray(p + 2, p + 2 + len);
      if (!len || name.every((c) => c === 0)) return null; // hidden SSID
      return { bssid: h.a3, essid: toHex(name) };
    }
    p += 2 + len;
  }
  return null;
}

interface Eapol {
  no: number;
  ap: string;
  sta: string;
  /** 1..4 in the 4-way handshake. */
  msg: number;
  anonce: Uint8Array;
  snonce: Uint8Array;
  mic: Uint8Array;
  /** Key-descriptor version (1 = MD5/RC4, 2 = SHA1-AES, 3 = AES-CMAC). */
  keyVer: number;
  /** The EAPOL frame (from the 802.1X header), MIC field zeroed, for the hash. */
  eapolFrame: Uint8Array;
  pmkid: Uint8Array | null;
  replay: bigint;
}

const ZERO = (n: number) => new Uint8Array(n);
const nonZero = (b: Uint8Array) => b.some((x) => x !== 0);

/** Parse an EAPOL-Key frame; `body` points at the 802.1X header (after the 0x888e EtherType). */
function eapol(raw: RawPacket, b: Uint8Array, body: number, ap: string, sta: string): Eapol | null {
  if (body + 4 > b.length || b[body + 1] !== 3) return null; // 802.1X version any, type 3 = EAPOL-Key
  const len = u16be(b, body + 2);
  const k = body + 4; // key descriptor
  if (k + 95 > b.length || k + 4 + len > b.length + 4) return null;
  if (b[k] !== 2 && b[k] !== 254) return null; // descriptor type RSN (2) or WPA (254)
  const keyInfo = u16be(b, k + 1);
  const keyVer = keyInfo & 7;
  if (!(keyInfo & 8)) return null; // group-key handshake: no passphrase material in it
  // The frame carries a single Key Nonce (k+13..k+45): the ANonce in message 1/3, the SNonce in 2/4.
  const nonce = b.slice(k + 13, k + 45);
  const mic = b.slice(k + 77, k + 93);
  const micSet = (keyInfo & 0x100) !== 0;
  const ack = (keyInfo & 0x80) !== 0;
  const install = (keyInfo & 0x40) !== 0;
  const secure = (keyInfo & 0x200) !== 0;
  const keyDataLen = u16be(b, k + 93);
  const keyData = b.slice(k + 95, Math.min(k + 95 + keyDataLen, b.length));
  // Which of the four messages, from the ACK / MIC / Install / Secure bits.
  let msg: number;
  if (ack && !micSet) msg = 1;
  else if (ack && micSet && install) msg = 3;
  // Message 4 has the Secure bit (WPA2) or no nonce (WPA1 leaves the bit out).
  else if (!ack && micSet) msg = secure || !nonZero(nonce) ? 4 : 2;
  else msg = 0;
  const fromAp = msg === 1 || msg === 3;
  const anonce = fromAp ? nonce : ZERO(32);
  const snonce = fromAp ? ZERO(32) : nonce;
  const eapolFrame = b.slice(body, body + 4 + len);
  // Zero the MIC in the copy (its offset inside the EAPOL frame is 4 + 77).
  const micOff = 4 + 77;
  for (let i = 0; i < 16 && micOff + i < eapolFrame.length; i++) eapolFrame[micOff + i] = 0;
  let pmkid: Uint8Array | null = null;
  if (msg === 1) pmkid = findPmkid(keyData);
  return {
    no: raw.no,
    ap,
    sta,
    msg,
    anonce,
    snonce,
    mic,
    keyVer,
    eapolFrame,
    pmkid,
    replay: replayOf(b, k + 5),
  };
}

const replayOf = (b: Uint8Array, o: number): bigint => {
  let v = 0n;
  for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[o + i] ?? 0);
  return v;
};

/** RSN PMKID KDE: OUI 00-0F-AC, data type 4, 16-byte PMKID. */
function findPmkid(keyData: Uint8Array): Uint8Array | null {
  let p = 0;
  while (p + 2 <= keyData.length) {
    if (keyData[p] !== 0xdd) {
      if (keyData[p] === 0) break;
      p += 2 + (keyData[p + 1] ?? 0);
      continue;
    }
    const len = keyData[p + 1]!;
    if (
      len >= 20 &&
      keyData[p + 2] === 0x00 &&
      keyData[p + 3] === 0x0f &&
      keyData[p + 4] === 0xac &&
      keyData[p + 5] === 0x04
    ) {
      const id = keyData.slice(p + 6, p + 22);
      if (nonZero(id)) return id;
    }
    p += 2 + len;
  }
  return null;
}

export interface Hc22000 {
  /** The hc22000 line. */
  line: string;
  kind: 'PMKID' | 'EAPOL';
  bssid: string;
  station: string;
  essid: string;
  /** Message pair for the EAPOL line (e.g. "M1M2"), or '' for PMKID. */
  pair: string;
}

export interface Problem {
  essid: string;
  bssid: string;
  text: string;
}

export interface WpaResult {
  networks: { bssid: string; essid: string }[];
  /** Messages seen, per (ap, sta). */
  messages: { ap: string; sta: string; seen: number[] }[];
  lines: Hc22000[];
  problems: Problem[];
  /** True when the capture holds no 802.11 frames at all. */
  notWlan: boolean;
}

const ascii = (hex: string): string => {
  let s = '';
  for (let i = 0; i < hex.length; i += 2) {
    const c = parseInt(hex.substr(i, 2), 16);
    s += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
  }
  return s;
};
export const essidText = ascii;

export function extractWpa(bytes: Uint8Array): WpaResult {
  const cap = readCapture(bytes);
  if (!cap.linkTypes.some((l) => WLAN_LINKS.has(l)))
    return { networks: [], messages: [], lines: [], problems: [], notWlan: true };
  const essids = new Map<string, string>();
  const eapols: Eapol[] = [];
  for (const raw of cap.packets) {
    if (!WLAN_LINKS.has(raw.link)) continue;
    const w = wlan(raw);
    if (!w) continue;
    const e = essidOf(w.b, w.h);
    if (e && !essids.has(e.bssid)) essids.set(e.bssid, e.essid);
    if (w.h.type !== 2) continue;
    const p = w.h.body;
    // LLC/SNAP then EtherType 0x888e (EAPOL).
    if (w.b[p] === 0xaa && w.b[p + 1] === 0xaa && w.b[p + 2] === 3 && p + 8 <= w.b.length) {
      if (u16be(w.b, p + 6) !== 0x888e) continue;
      const ap = w.h.toDs ? w.h.a1 : w.h.a2;
      const sta = w.h.toDs ? w.h.a2 : w.h.a1;
      const ev = eapol(raw, w.b, p + 8, ap, sta);
      if (ev) eapols.push(ev);
    }
  }
  return assemble(essids, eapols);
}

/**
 * The ANonces that can go with a station message (2, or a 4 that repeats its SNonce). A capture often
 * holds several handshakes of the same station, each with its own ANonce, and a line that mixes two
 * of them can never be cracked: match on the replay counter first, nearest packet first, and say so
 * in the message-pair byte (bit 7) when only the order in the capture links them.
 * When messages 1 and 3 both fit but disagree (one belongs to a handshake that was cut), both are
 * kept. Pair values are hashcat's: 0 = M1+M2, 1 = M1+M4, 2 = M2+M3, 5 = M3+M4.
 */
function anoncesFor(m: Eapol, list: Eapol[]): { from: Eapol; flag: number }[] {
  const near = (msg: number, replay: bigint | null): Eapol | null => {
    // Message 1 comes before the answer; message 3 comes after message 2 and before message 4.
    const after = msg === 3 && m.msg === 2;
    const fit = list.filter(
      (e) =>
        e.msg === msg &&
        nonZero(e.anonce) &&
        (after ? e.no > m.no : e.no < m.no) &&
        (replay === null || e.replay === replay),
    );
    return (after ? fit[0] : fit[fit.length - 1]) ?? null;
  };
  const tries: [msg: number, replay: bigint, flag: number][] =
    m.msg === 2
      ? [
          [1, m.replay, 0],
          [3, m.replay + 1n, 2],
        ]
      : [
          [3, m.replay, 5],
          [1, m.replay - 1n, 1],
        ];
  const out: { from: Eapol; flag: number }[] = [];
  const add = (from: Eapol | null, flag: number) => {
    if (from && !out.some((x) => toHex(x.from.anonce) === toHex(from.anonce)))
      out.push({ from, flag });
  };
  for (const [msg, replay, flag] of tries) add(near(msg, replay), flag);
  if (!out.length) for (const [msg, , flag] of tries) add(near(msg, null), flag | 0x80);
  return out;
}

/** Pair the handshake messages and build the hc22000 lines. */
function assemble(essids: Map<string, string>, eapols: Eapol[]): WpaResult {
  const byPair = new Map<string, Eapol[]>();
  for (const e of eapols) {
    const key = `${e.ap}|${e.sta}`;
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key)!.push(e);
  }
  const lines: Hc22000[] = [];
  const problems: Problem[] = [];
  const messages: { ap: string; sta: string; seen: number[] }[] = [];
  const seenLine = new Set<string>();
  for (const [key, list] of byPair) {
    const [ap, sta] = key.split('|') as [string, string];
    const essidHex = essids.get(ap) ?? '';
    const essid = essidHex ? essidText(essidHex) : ap;
    messages.push({ ap, sta, seen: [...new Set(list.map((e) => e.msg))].sort() });
    const apHex = ap.replace(/:/g, '');
    const staHex = sta.replace(/:/g, '');
    // PMKID (message 1): needs no second frame.
    for (const e of list) {
      if (!e.pmkid || e.keyVer === 0) continue;
      // Key version 3 (PSK-SHA256): the PMKID is an HMAC-SHA256, which hashcat learns from bit 1.
      const line = `WPA*01*${toHex(e.pmkid)}*${apHex}*${staHex}*${essidHex}***${e.keyVer === 3 ? '03' : ''}`;
      if (!seenLine.has(line)) {
        seenLine.add(line);
        lines.push({ line, kind: 'PMKID', bssid: ap, station: sta, essid, pair: '' });
      }
    }
    if (!essidHex) {
      problems.push({ essid: ap, bssid: ap, text: 'noEssid' });
    }
    // Key version 0 leaves the method to the AKM (WPA3-SAE, OWE...): no passphrase hash there.
    if (list.every((e) => e.keyVer === 0)) {
      problems.push({ essid, bssid: ap, text: 'notPsk' });
      continue;
    }
    // EAPOL: an ANonce (message 1 or 3) and a station frame with a MIC and its SNonce. Message 4
    // usually comes with a zero nonce: without the SNonce nothing can be computed from it.
    const micMsgs = list.filter(
      (e) => (e.msg === 2 || e.msg === 4) && e.keyVer !== 0 && nonZero(e.mic) && nonZero(e.snonce),
    );
    let paired = false;
    for (const m of micMsgs) {
      for (const a of anoncesFor(m, list)) {
        paired = true;
        const pair = `M${a.from.msg}M${m.msg}`;
        const flag = a.flag.toString(16).padStart(2, '0');
        const line = `WPA*02*${toHex(m.mic)}*${apHex}*${staHex}*${essidHex}*${toHex(a.from.anonce)}*${toHex(m.eapolFrame)}*${flag}`;
        if (!seenLine.has(line)) {
          seenLine.add(line);
          lines.push({ line, kind: 'EAPOL', bssid: ap, station: sta, essid, pair });
        }
      }
    }
    if (paired) continue;
    if (!micMsgs.length) problems.push({ essid, bssid: ap, text: 'noMic' });
    else if (!list.some((e) => e.pmkid)) problems.push({ essid, bssid: ap, text: 'noAnonce' });
  }
  const networks = [...essids].map(([bssid, e]) => ({ bssid, essid: essidText(e) }));
  return { networks, messages, lines, problems, notWlan: false };
}
