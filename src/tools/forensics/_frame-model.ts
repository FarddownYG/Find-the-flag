/**
 * Frame analyzer, structure side: where each field of a frame is, for a frame whose bytes may be
 * unknown (masked "??"). The display itself goes through the shared dissector; this module only
 * locates the fields the reconstruction reasons about (addresses, lengths, types, checksums) and
 * builds what each checksum covers. Pure: no DOM, no I/O, never throws on short input.
 */
import { crc32 } from '../stego/_crc32';

export type Link = 'ethernet' | 'ip' | 'sll';
export type FcsMode = 'auto' | 'present' | 'absent';

export interface Frame {
  /** 1-based, as listed. */
  no: number;
  bytes: Uint8Array;
  /** 1 where the byte is known (given, or reconstructed). */
  known: Uint8Array;
  /** 1 where the input showed "??": what the challenge hides. */
  masked: Uint8Array;
  link: Link;
  /** Capture time in seconds (pcap input only). */
  time?: number;
}

export interface VlanTag {
  /** Offset of the TPID; the TCI follows. */
  off: number;
}

export interface L3v4 {
  kind: 'ipv4';
  off: number;
  hdrLen: number;
  /** End of the IP packet (total length when known, else what the frame holds). */
  end: number;
  /** End derived from the frame rather than read from the length field. */
  endGuessed: boolean;
  proto: number | null;
}
export interface L3v6 {
  kind: 'ipv6';
  off: number;
  end: number;
  endGuessed: boolean;
  /** Offset of the Next Header byte that names the upper layer (after extension headers). */
  nhOff: number;
  /** Start of the upper layer. */
  upper: number;
  proto: number | null;
}
export interface Arp {
  kind: 'arp';
  off: number;
  end: number;
}
export type L3 = L3v4 | L3v6 | Arp;

export interface L4 {
  kind: 'icmp' | 'icmpv6' | 'tcp' | 'udp';
  off: number;
  end: number;
  /** Offset of the checksum field. */
  ck: number;
}

export interface Fcs {
  off: number;
  /** How the FCS was found: forced by the option, CRC match, or the 4-byte trailer. */
  how: 'option' | 'crc' | 'trailer';
}

export interface Structure {
  /** Offset of the EtherType that names the layer-3 protocol (-1 for raw IP). */
  etOff: number;
  tags: VlanTag[];
  l3: L3 | null;
  l4: L4 | null;
  fcs: Fcs | null;
  /** Data end: the frame without its FCS. */
  dataEnd: number;
  /** Why the structure stops early (a masked type field...), as a locale key suffix. */
  stop: string | null;
  stopOff: number;
}

export const TPIDS = [0x8100, 0x88a8, 0x9100];
const EXT_HEADERS = new Set([0, 43, 60]);

/** Byte at `o`, or null when unknown or out of range. */
export function k8(f: Frame, o: number): number | null {
  return o >= 0 && o < f.bytes.length && f.known[o] ? f.bytes[o]! : null;
}
export function k16(f: Frame, o: number): number | null {
  const a = k8(f, o);
  const b = k8(f, o + 1);
  return a === null || b === null ? null : (a << 8) | b;
}
export function allKnown(f: Frame, off: number, len: number): boolean {
  if (off < 0 || off + len > f.bytes.length) return false;
  for (let i = off; i < off + len; i++) if (!f.known[i]) return false;
  return true;
}
export function unknownIn(f: Frame, off: number, len: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, off); i < Math.min(f.bytes.length, off + len); i++)
    if (!f.known[i]) out.push(i);
  return out;
}

const le32 = (b: Uint8Array, o: number) =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/** True when the last 4 bytes are a valid Ethernet FCS (CRC-32, little-endian) of the rest. */
export function fcsValid(f: Frame): boolean {
  const n = f.bytes.length;
  if (n < 18 || !allKnown(f, 0, n)) return false;
  return crc32(f.bytes.subarray(0, n - 4)) === le32(f.bytes, n - 4);
}
export const fcsStored = (f: Frame): number | null =>
  allKnown(f, f.bytes.length - 4, 4) ? le32(f.bytes, f.bytes.length - 4) : null;

/** Where the layer-3 header starts for this link, and the EtherType offset (-1 for raw IP). */
function l2(f: Frame): { etOff: number; tags: VlanTag[]; stop: string | null } {
  if (f.link === 'ip') return { etOff: -1, tags: [], stop: null };
  let etOff = f.link === 'sll' ? 14 : 12;
  const tags: VlanTag[] = [];
  for (let i = 0; i < 4; i++) {
    const et = k16(f, etOff);
    if (et === null) return { etOff, tags, stop: 'etherType' };
    if (!TPIDS.includes(et)) break;
    tags.push({ off: etOff });
    etOff += 4;
  }
  return { etOff, tags, stop: null };
}

/**
 * Locate the fields. `fcs` decides whether the last 4 bytes are an Ethernet FCS; in auto mode
 * they are when the CRC matches, or when exactly 4 bytes follow the IP packet.
 */
export function structure(f: Frame, fcsMode: FcsMode): Structure {
  const n = f.bytes.length;
  const { etOff, tags, stop } = l2(f);
  const s: Structure = {
    etOff,
    tags,
    l3: null,
    l4: null,
    fcs: null,
    dataEnd: n,
    stop,
    stopOff: stop ? etOff : -1,
  };
  const eth = f.link !== 'ip';
  if (eth && fcsMode === 'present' && n >= 18) s.fcs = { off: n - 4, how: 'option' };
  else if (eth && fcsMode === 'auto' && fcsValid(f)) s.fcs = { off: n - 4, how: 'crc' };
  if (s.fcs) s.dataEnd = n - 4;
  if (stop) return s;
  const at = etOff < 0 ? 0 : etOff + 2;
  let kind: 'ipv4' | 'ipv6' | 'arp' | null;
  if (etOff < 0) {
    const v = k8(f, 0);
    if (v === null) return { ...s, stop: 'ipVersion', stopOff: 0 };
    kind = v >> 4 === 4 ? 'ipv4' : v >> 4 === 6 ? 'ipv6' : null;
  } else {
    const et = k16(f, etOff)!;
    kind = et === 0x0800 ? 'ipv4' : et === 0x86dd ? 'ipv6' : et === 0x0806 ? 'arp' : null;
  }
  if (!kind) return { ...s, stop: 'unsupported', stopOff: at };
  let l3: L3;
  if (kind === 'arp') {
    if (at + 28 > s.dataEnd) return { ...s, stop: 'short', stopOff: at };
    s.l3 = { kind: 'arp', off: at, end: at + 28 };
    return s;
  }
  if (kind === 'ipv4') {
    const vihl = k8(f, at);
    const ihl = vihl === null ? 20 : (vihl & 15) * 4;
    if (ihl < 20 || at + ihl > s.dataEnd) return { ...s, stop: 'short', stopOff: at };
    const tl = k16(f, at + 2);
    const endGuessed = tl === null;
    const end = endGuessed ? s.dataEnd : Math.min(at + tl, s.dataEnd);
    l3 = { kind: 'ipv4', off: at, hdrLen: ihl, end, endGuessed, proto: k8(f, at + 9) };
  } else {
    if (at + 40 > s.dataEnd) return { ...s, stop: 'short', stopOff: at };
    const pl = k16(f, at + 4);
    const endGuessed = pl === null;
    const end = endGuessed ? s.dataEnd : Math.min(at + 40 + pl, s.dataEnd);
    // Walk hop-by-hop / routing / destination options headers to the upper layer.
    let nhOff = at + 6;
    let upper = at + 40;
    let proto = k8(f, nhOff);
    for (let i = 0; i < 4 && proto !== null && EXT_HEADERS.has(proto); i++) {
      const len = k8(f, upper + 1);
      if (len === null || upper + 8 > end) {
        proto = null;
        break;
      }
      nhOff = upper;
      upper += (len + 1) * 8;
      proto = k8(f, nhOff);
    }
    l3 = { kind: 'ipv6', off: at, end, endGuessed, nhOff, upper, proto };
  }
  s.l3 = l3;
  // In auto mode, 4 bytes left after the IP packet are the FCS even when its CRC is wrong.
  if (eth && fcsMode === 'auto' && !s.fcs && !l3.endGuessed && n - l3.end === 4) {
    s.fcs = { off: n - 4, how: 'trailer' };
    s.dataEnd = n - 4;
  }
  const proto = l3.proto;
  if (proto === null) {
    const stopOff = l3.kind === 'ipv4' ? l3.off + 9 : l3.nhOff;
    return { ...s, stop: 'protocol', stopOff };
  }
  const l4Off = l3.kind === 'ipv4' ? l3.off + l3.hdrLen : l3.upper;
  if (l3.kind === 'ipv4') {
    const fo = k16(f, l3.off + 6);
    if (fo !== null && (fo & 0x3fff) !== 0) return { ...s, stop: 'fragment', stopOff: l3.off + 6 };
  }
  const k: L4['kind'] | null =
    proto === 1 && l3.kind === 'ipv4'
      ? 'icmp'
      : proto === 58 && l3.kind === 'ipv6'
        ? 'icmpv6'
        : proto === 6
          ? 'tcp'
          : proto === 17
            ? 'udp'
            : null;
  if (!k) return s;
  const need = k === 'tcp' ? 20 : k === 'udp' ? 8 : 4;
  if (l4Off + need > l3.end) return { ...s, stop: 'short', stopOff: l4Off };
  const ck = k === 'tcp' ? l4Off + 16 : k === 'udp' ? l4Off + 6 : l4Off + 2;
  s.l4 = { kind: k, off: l4Off, end: l3.end, ck };
  return s;
}

// ---------- checksums ----------

/**
 * The bytes a checksum covers, in order: `pos` is the frame offset of each byte, or -1 for a
 * constant of the pseudo-header (whose value is in `val`).
 */
export interface Coverage {
  pos: number[];
  val: number[];
  /** Frame offset of the 16-bit checksum field. */
  ck: number;
}

function cover(c: Coverage, f: Frame, off: number, len: number): void {
  for (let i = off; i < off + len; i++) {
    c.pos.push(i);
    c.val.push(f.bytes[i] ?? 0);
  }
}
function constant(c: Coverage, ...bytes: number[]): void {
  for (const b of bytes) {
    c.pos.push(-1);
    c.val.push(b & 0xff);
  }
}

/** IPv4 header checksum coverage. */
export function coverIPv4(f: Frame, l3: L3v4): Coverage {
  const c: Coverage = { pos: [], val: [], ck: l3.off + 10 };
  cover(c, f, l3.off, l3.hdrLen);
  return c;
}

/**
 * Upper-layer checksum coverage: pseudo-header (IPv6, or IPv4 for TCP/UDP) then the segment.
 * `proto` is the upper-layer number used in the pseudo-header (a candidate when it is masked).
 */
export function coverL4(
  f: Frame,
  l3: L3v4 | L3v6,
  l4Off: number,
  end: number,
  proto: number,
  ck: number,
): Coverage {
  const c: Coverage = { pos: [], val: [], ck };
  const len = Math.max(0, end - l4Off);
  if (l3.kind === 'ipv6') {
    cover(c, f, l3.off + 8, 32);
    constant(c, len >>> 24, len >>> 16, len >>> 8, len, 0, 0, 0, proto);
  } else if (proto !== 1) {
    cover(c, f, l3.off + 12, 8);
    constant(c, 0, proto, len >>> 8, len);
  }
  cover(c, f, l4Off, len);
  return c;
}

/** Ones'-complement sum, folded to 16 bits. */
export function onesSum(vals: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < vals.length; i += 2)
    s += ((vals[i]! & 0xff) << 8) | ((vals[i + 1] ?? 0) & 0xff);
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return s;
}
export const onesAdd = (a: number, b: number): number => {
  const s = a + b;
  return ((s & 0xffff) + (s >>> 16)) & 0xffff;
};
export const onesSub = (a: number, b: number): number => onesAdd(a, ~b & 0xffff);

/** The checksum this coverage should carry (its own field counted as zero). */
export function expectedChecksum(c: Coverage): number {
  const v = c.val.slice();
  for (let i = 0; i < c.pos.length; i++) if (c.pos[i] === c.ck || c.pos[i] === c.ck + 1) v[i] = 0;
  return ~onesSum(v) & 0xffff;
}

/** Stored and expected agree (0xffff and 0x0000 are the same value in ones' complement). */
export const checksumMatches = (stored: number, expected: number): boolean =>
  stored === expected ||
  (stored === 0xffff && expected === 0) ||
  (stored === 0 && expected === 0xffff);

/** Frame offsets this coverage reads that are still unknown (the checksum field included). */
export function unknownCovered(f: Frame, c: Coverage): number[] {
  const out: number[] = [];
  for (const p of c.pos) if (p >= 0 && !f.known[p]) out.push(p);
  return out;
}

/**
 * Solve the one 16-bit word that holds every unknown byte of a coverage whose stored checksum is
 * known: the sum of all words (checksum included) must be 0xffff. Returns the word's index in the
 * coverage and the candidate values (two when the answer is 0x0000 / 0xffff).
 */
export function solveWord(f: Frame, c: Coverage): { word: number; values: number[] } | null {
  const idx: number[] = [];
  for (let i = 0; i < c.pos.length; i++) if (c.pos[i]! >= 0 && !f.known[c.pos[i]!]) idx.push(i);
  if (idx.length === 0 || idx.length > 2) return null;
  const word = idx[0]! >> 1;
  if (idx.some((i) => i >> 1 !== word)) return null;
  const v = c.val.slice();
  v[word * 2] = 0;
  if (word * 2 + 1 < v.length) v[word * 2 + 1] = 0;
  const need = ~onesSum(v) & 0xffff;
  const values = need === 0 || need === 0xffff ? [0, 0xffff] : [need];
  return { word, values };
}

// ---------- Ethernet FCS as a linear system ----------

/**
 * CRC-32 is affine over GF(2): with up to 4 unknown bytes before a known FCS, each unknown bit
 * flips a fixed pattern of CRC bits, so the bytes come out of a 32-equation linear system.
 * Returns the unique values, or null when the system has no single solution.
 */
export function solveFcs(f: Frame, unknown: number[]): number[] | null {
  const n = f.bytes.length;
  const stored = fcsStored(f);
  if (stored === null || unknown.length === 0 || unknown.length > 4) return null;
  const base = Uint8Array.from(f.bytes.subarray(0, n - 4));
  for (const p of unknown) base[p] = 0;
  const c0 = crc32(base);
  const zeros = new Uint8Array(n - 4);
  const z0 = crc32(zeros);
  // Column j = CRC bits flipped by unknown bit j.
  const cols: number[] = [];
  for (const p of unknown) {
    for (let bit = 7; bit >= 0; bit--) {
      zeros[p] = 1 << bit;
      cols.push((crc32(zeros) ^ z0) >>> 0);
      zeros[p] = 0;
    }
  }
  const target = (stored ^ c0) >>> 0;
  const m = cols.length;
  // Rows: 32 equations; each row = bitmask over m unknowns + rhs bit.
  const rows: { a: number[]; r: number }[] = [];
  for (let b = 0; b < 32; b++) {
    const a: number[] = [];
    for (let j = 0; j < m; j++) a.push((cols[j]! >>> b) & 1);
    rows.push({ a, r: (target >>> b) & 1 });
  }
  const pivotRow: number[] = [];
  let r = 0;
  for (let col = 0; col < m; col++) {
    let piv = -1;
    for (let i = r; i < rows.length; i++)
      if (rows[i]!.a[col]) {
        piv = i;
        break;
      }
    if (piv < 0) return null; // a free bit: several answers
    [rows[r], rows[piv]] = [rows[piv]!, rows[r]!];
    for (let i = 0; i < rows.length; i++) {
      if (i !== r && rows[i]!.a[col]) {
        for (let j = col; j < m; j++) rows[i]!.a[j]! ^= rows[r]!.a[j]!;
        rows[i]!.r ^= rows[r]!.r;
      }
    }
    pivotRow.push(r);
    r++;
  }
  for (let i = r; i < rows.length; i++) if (rows[i]!.r) return null; // inconsistent
  const bits = pivotRow.map((pr) => rows[pr]!.r);
  const out: number[] = [];
  for (let u = 0; u < unknown.length; u++) {
    let v = 0;
    for (let bit = 0; bit < 8; bit++) v = (v << 1) | bits[u * 8 + bit]!;
    out.push(v);
  }
  return out;
}

export function fcsOf(f: Frame): number {
  return crc32(f.bytes.subarray(0, f.bytes.length - 4));
}
