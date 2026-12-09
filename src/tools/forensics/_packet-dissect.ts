/**
 * Packet dissector: raw bytes -> layers of fields (offset, length, raw hex, meaning), the way
 * Wireshark's packet tree shows them. Pure: no DOM, no I/O. Protocol names (ICMP types, EtherTypes,
 * TCP options...) are the standard English terms; structure words go through the locale files.
 * A damaged or truncated packet never throws: the dissection keeps what is there and adds a note.
 */
import { toolT } from '../../i18n/tool-text';
import { toHex, u16be, u32be } from '../../lib/bytes';
import { fmtIPv4, fmtIPv6, fmtMac, printable } from './_pcap-addr';
import { TCP_PORTS, tcpFlagNames } from './_pcap-decode';
import { dnsRcodeName, dnsTypeName, parseDns } from './_pcap-dns';

const T = toolT('packet-decode');

export type StartAt = 'auto' | 'ethernet' | 'ip' | 'linux-sll';

export interface Field {
  label: string;
  value: string;
  /** Byte offset from the start of the packet; -1 when the value has no fixed position. */
  off: number;
  len: number;
  hex: string;
}
export interface Layer {
  name: string;
  fields: Field[];
}
export interface Note {
  level: 'warn' | 'info';
  text: string;
}
export interface Dissection {
  layers: Layer[];
  notes: Note[];
  /** Layer names in order ("Ethernet II", "IPv4", "TCP"...). */
  chain: string[];
  /** "192.168.1.10:51234 → 93.184.216.34:80 [SYN]" or a protocol sentence; '' when unknown. */
  flow: string;
  /** Deepest application payload (for "Send to"). */
  payload: Uint8Array | null;
}

const UDP_PORTS: Record<number, string> = {
  53: 'DNS',
  67: 'DHCP',
  68: 'DHCP',
  69: 'TFTP',
  123: 'NTP',
  137: 'NBNS',
  161: 'SNMP',
  162: 'SNMP',
  443: 'QUIC',
  500: 'ISAKMP',
  514: 'Syslog',
  1900: 'SSDP',
  5353: 'mDNS',
  5355: 'LLMNR',
};

const ETHERTYPES: Record<number, string> = {
  0x0800: 'IPv4',
  0x0806: 'ARP',
  0x0842: 'Wake-on-LAN',
  0x8035: 'RARP',
  0x8100: '802.1Q VLAN',
  0x86dd: 'IPv6',
  0x8847: 'MPLS unicast',
  0x8848: 'MPLS multicast',
  0x8863: 'PPPoE discovery',
  0x8864: 'PPPoE session',
  0x888e: 'EAPOL',
  0x88a8: '802.1ad (QinQ)',
  0x88cc: 'LLDP',
  0x9100: 'QinQ (legacy)',
  0x6558: 'Transparent Ethernet bridging',
};

const IP_PROTOS: Record<number, string> = {
  0: 'HOPOPT',
  1: 'ICMP',
  2: 'IGMP',
  4: 'IPv4',
  6: 'TCP',
  17: 'UDP',
  41: 'IPv6',
  43: 'IPv6-Route',
  44: 'IPv6-Frag',
  47: 'GRE',
  50: 'ESP',
  51: 'AH',
  58: 'ICMPv6',
  60: 'IPv6-Opts',
  89: 'OSPF',
  112: 'VRRP',
  132: 'SCTP',
};

const ICMP_TYPES: Record<number, string> = {
  0: 'Echo reply',
  3: 'Destination unreachable',
  4: 'Source quench',
  5: 'Redirect',
  8: 'Echo request',
  9: 'Router advertisement',
  10: 'Router solicitation',
  11: 'Time exceeded',
  12: 'Parameter problem',
  13: 'Timestamp request',
  14: 'Timestamp reply',
  17: 'Address mask request',
  18: 'Address mask reply',
};
const ICMP_CODES: Record<number, string[]> = {
  3: [
    'Network unreachable',
    'Host unreachable',
    'Protocol unreachable',
    'Port unreachable',
    'Fragmentation needed and DF set',
    'Source route failed',
    'Destination network unknown',
    'Destination host unknown',
    'Source host isolated',
    'Network administratively prohibited',
    'Host administratively prohibited',
    'Network unreachable for TOS',
    'Host unreachable for TOS',
    'Communication administratively prohibited',
  ],
  5: [
    'Redirect for network',
    'Redirect for host',
    'Redirect for TOS and network',
    'Redirect for TOS and host',
  ],
  11: ['TTL exceeded in transit', 'Fragment reassembly time exceeded'],
  12: ['Pointer indicates the error', 'Missing a required option', 'Bad length'],
};

const ICMP6_TYPES: Record<number, string> = {
  1: 'Destination unreachable',
  2: 'Packet too big',
  3: 'Time exceeded',
  4: 'Parameter problem',
  128: 'Echo request',
  129: 'Echo reply',
  130: 'Multicast listener query',
  131: 'Multicast listener report',
  132: 'Multicast listener done',
  133: 'Router solicitation',
  134: 'Router advertisement',
  135: 'Neighbor solicitation',
  136: 'Neighbor advertisement',
  137: 'Redirect',
  143: 'Multicast listener report v2',
};
const ICMP6_CODES: Record<number, string[]> = {
  1: [
    'No route to destination',
    'Administratively prohibited',
    'Beyond scope of source address',
    'Address unreachable',
    'Port unreachable',
    'Source address failed policy',
    'Reject route to destination',
  ],
  3: ['Hop limit exceeded in transit', 'Fragment reassembly time exceeded'],
  4: ['Erroneous header field', 'Unrecognized next header', 'Unrecognized IPv6 option'],
};

const DSCP: Record<number, string> = {
  0: 'CS0',
  8: 'CS1',
  10: 'AF11',
  12: 'AF12',
  14: 'AF13',
  16: 'CS2',
  18: 'AF21',
  20: 'AF22',
  22: 'AF23',
  24: 'CS3',
  26: 'AF31',
  28: 'AF32',
  30: 'AF33',
  32: 'CS4',
  34: 'AF41',
  36: 'AF42',
  38: 'AF43',
  40: 'CS5',
  46: 'EF',
  48: 'CS6',
  56: 'CS7',
};

const IPV4_OPTS: Record<number, string> = {
  0: 'End of options (EOL)',
  1: 'No operation (NOP)',
  7: 'Record route',
  68: 'Timestamp',
  130: 'Security',
  131: 'Loose source route',
  137: 'Strict source route',
  148: 'Router alert',
};

const HTTP_METHODS = [
  'GET',
  'POST',
  'HEAD',
  'PUT',
  'DELETE',
  'OPTIONS',
  'PATCH',
  'CONNECT',
  'TRACE',
];
const MAX_LIST = 64;

const hex = (n: number, w = 2) => `0x${n.toString(16).padStart(w, '0')}`;

/** Ones'-complement sum of 16-bit words, folded (0xffff means a valid checksum when included). */
export function sum16(b: Uint8Array, init = 0): number {
  let s = init;
  for (let i = 0; i + 1 < b.length; i += 2) s += (b[i]! << 8) | b[i + 1]!;
  if (b.length % 2) s += b[b.length - 1]! << 8;
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
  return s;
}

const join = (...parts: Uint8Array[]): Uint8Array => {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** Checksum of `seg` (checksum field at `at`) with an optional pseudo-header: stored vs expected. */
function checkOf(seg: Uint8Array, at: number, pseudo: Uint8Array | null) {
  const stored = u16be(seg, at);
  const zeroed = Uint8Array.from(seg);
  zeroed[at] = 0;
  zeroed[at + 1] = 0;
  const expected = ~sum16(pseudo ? join(pseudo, zeroed) : zeroed) & 0xffff;
  return { stored, expected, ok: stored === expected || (stored === 0xffff && expected === 0) };
}

interface L3 {
  /** Pseudo-header for a given protocol number and upper-layer length. */
  pseudo: (proto: number, len: number) => Uint8Array;
  v6: boolean;
  src: string;
  dst: string;
  /** Upper-layer data complete (not truncated, not a fragment): checksums can be verified. */
  whole: boolean;
}

class Dissector {
  layers: Layer[] = [];
  notes: Note[] = [];
  chain: string[] = [];
  flow = '';
  payload: Uint8Array | null = null;

  constructor(
    readonly b: Uint8Array,
    readonly checksumNotes = true,
  ) {}

  warn(text: string): void {
    this.notes.push({ level: 'warn', text });
  }

  layer(name: string): Layer {
    const l: Layer = { name, fields: [] };
    this.layers.push(l);
    this.chain.push(name);
    return l;
  }

  field(l: Layer, label: string, value: string, off: number, len: number): void {
    const bytes = off >= 0 ? this.b.subarray(off, Math.min(off + len, this.b.length)) : null;
    const shown = bytes ? toHex(bytes.subarray(0, 16), ' ') + (bytes.length > 16 ? ' …' : '') : '';
    l.fields.push({ label, value, off, len: off >= 0 ? len : 0, hex: shown });
  }

  /** True when [off, off+n) is inside `end`; otherwise a truncation note is added. */
  has(off: number, n: number, end: number, what: string): boolean {
    if (off + n <= end) return true;
    this.warn(T('note.truncated', { layer: what, need: n, have: Math.max(0, end - off) }));
    return false;
  }

  checksumValue(c: { stored: number; expected: number; ok: boolean } | null, what: string): string {
    if (!c) return `${hex(0, 4)} (${T('v.notVerified')})`;
    if (c.ok) return `${hex(c.stored, 4)} (${T('v.correct')})`;
    if (this.checksumNotes) {
      this.warn(
        T('note.badChecksum', {
          layer: what,
          stored: hex(c.stored, 4),
          expected: hex(c.expected, 4),
        }),
      );
    }
    return `${hex(c.stored, 4)} (${T('v.incorrect', { expected: hex(c.expected, 4) })})`;
  }

  // ---------- link layers ----------

  start(at: StartAt): void {
    const b = this.b;
    let mode = at;
    if (mode === 'auto') {
      if (looksIPv4(b)) mode = 'ip';
      else if (looksIPv6(b)) mode = 'ip';
      else mode = 'ethernet';
    }
    if (mode === 'ip') {
      if (b.length === 0) return;
      const ver = b[0]! >> 4;
      if (ver === 4) this.ipv4(0, b.length);
      else if (ver === 6) this.ipv6(0, b.length);
      else this.raw(0, b.length);
    } else if (mode === 'linux-sll') this.sll(0, b.length);
    else this.ethernet(0, b.length);
  }

  mac(off: number): string {
    const b0 = this.b[off]!;
    const m = fmtMac(this.b, off);
    const cast =
      m === 'ff:ff:ff:ff:ff:ff' ? T('v.broadcast') : b0 & 1 ? T('v.multicast') : T('v.unicast');
    return `${m} (${cast}, ${b0 & 2 ? T('v.local') : T('v.global')})`;
  }

  ethernet(off: number, end: number): void {
    const l = this.layer('Ethernet II');
    if (!this.has(off, 14, end, 'Ethernet')) return this.rest(l, off, end);
    this.field(l, T('f.dst'), this.mac(off), off, 6);
    this.field(l, T('f.src'), this.mac(off + 6), off + 6, 6);
    const et = u16be(this.b, off + 12);
    if (et <= 1500) {
      this.field(l, T('f.length'), `${et}`, off + 12, 2);
      this.llc(off + 14, end);
      return;
    }
    this.field(
      l,
      T('f.etherType'),
      `${hex(et, 4)} (${ETHERTYPES[et] ?? T('v.unknown')})`,
      off + 12,
      2,
    );
    this.byEtherType(et, off + 14, end);
  }

  sll(off: number, end: number): void {
    const l = this.layer('Linux cooked capture');
    if (!this.has(off, 16, end, 'Linux SLL')) return this.rest(l, off, end);
    const kinds = [
      T('v.sllHost'),
      T('v.sllBroadcast'),
      T('v.sllMulticast'),
      T('v.sllOther'),
      T('v.sllOut'),
    ];
    const pt = u16be(this.b, off);
    this.field(l, T('f.packetType'), `${pt} (${kinds[pt] ?? T('v.unknown')})`, off, 2);
    this.field(l, T('f.hwType'), `${u16be(this.b, off + 2)}`, off + 2, 2);
    const alen = Math.min(u16be(this.b, off + 4), 8);
    this.field(l, T('f.addrLen'), `${u16be(this.b, off + 4)}`, off + 4, 2);
    this.field(
      l,
      T('f.address'),
      toHex(this.b.subarray(off + 6, off + 6 + alen), ':'),
      off + 6,
      alen,
    );
    const et = u16be(this.b, off + 14);
    this.field(
      l,
      T('f.etherType'),
      `${hex(et, 4)} (${ETHERTYPES[et] ?? T('v.unknown')})`,
      off + 14,
      2,
    );
    this.byEtherType(et, off + 16, end);
  }

  llc(off: number, end: number): void {
    const l = this.layer('LLC');
    if (!this.has(off, 3, end, 'LLC')) return this.rest(l, off, end);
    const d = this.b[off]!;
    const s = this.b[off + 1]!;
    this.field(l, 'DSAP', hex(d), off, 1);
    this.field(l, 'SSAP', hex(s), off + 1, 1);
    const ctlLen = (this.b[off + 2]! & 3) === 3 ? 1 : 2;
    if (!this.has(off + 2, ctlLen, end, 'LLC')) return;
    this.field(
      l,
      T('f.control'),
      toHex(this.b.subarray(off + 2, off + 2 + ctlLen)),
      off + 2,
      ctlLen,
    );
    const next = off + 2 + ctlLen;
    if (d === 0xaa && s === 0xaa && this.has(next, 5, end, 'SNAP')) {
      const sn = this.layer('SNAP');
      this.field(sn, 'OUI', toHex(this.b.subarray(next, next + 3), ':'), next, 3);
      const pid = u16be(this.b, next + 3);
      this.field(
        sn,
        T('f.protocol'),
        `${hex(pid, 4)} (${ETHERTYPES[pid] ?? T('v.unknown')})`,
        next + 3,
        2,
      );
      this.byEtherType(pid, next + 5, end);
      return;
    }
    this.rest(l, next, end);
  }

  byEtherType(et: number, off: number, end: number): void {
    if (et === 0x0800) this.ipv4(off, end);
    else if (et === 0x86dd) this.ipv6(off, end);
    else if (et === 0x0806 || et === 0x8035) this.arp(off, end, et === 0x8035);
    else if (et === 0x8100 || et === 0x88a8 || et === 0x9100) this.vlan(off, end);
    else if (et === 0x6558) this.ethernet(off, end);
    else this.raw(off, end);
  }

  vlan(off: number, end: number): void {
    const l = this.layer('802.1Q');
    if (!this.has(off, 4, end, '802.1Q')) return this.rest(l, off, end);
    const tci = u16be(this.b, off);
    this.field(l, T('f.priority'), `${tci >> 13}`, off, 2);
    this.field(l, 'DEI', `${(tci >> 12) & 1}`, off, 2);
    this.field(l, 'VLAN ID', `${tci & 0xfff}`, off, 2);
    const et = u16be(this.b, off + 2);
    this.field(
      l,
      T('f.etherType'),
      `${hex(et, 4)} (${ETHERTYPES[et] ?? T('v.unknown')})`,
      off + 2,
      2,
    );
    this.byEtherType(et, off + 4, end);
  }

  arp(off: number, end: number, rarp: boolean): void {
    const l = this.layer(rarp ? 'RARP' : 'ARP');
    if (!this.has(off, 8, end, 'ARP')) return this.rest(l, off, end);
    const b = this.b;
    const ht = u16be(b, off);
    const pt = u16be(b, off + 2);
    const hl = b[off + 4]!;
    const pl = b[off + 5]!;
    const op = u16be(b, off + 6);
    this.field(l, T('f.hwType'), ht === 1 ? 'Ethernet (1)' : `${ht}`, off, 2);
    this.field(
      l,
      T('f.protocolType'),
      `${hex(pt, 4)} (${ETHERTYPES[pt] ?? T('v.unknown')})`,
      off + 2,
      2,
    );
    this.field(l, T('f.hwSize'), `${hl}`, off + 4, 1);
    this.field(l, T('f.protoSize'), `${pl}`, off + 5, 1);
    const ops: Record<number, string> = {
      1: T('v.request'),
      2: T('v.reply'),
      3: `RARP ${T('v.request')}`,
      4: `RARP ${T('v.reply')}`,
    };
    this.field(l, T('f.opcode'), `${op} (${ops[op] ?? T('v.unknown')})`, off + 6, 2);
    if (!this.has(off + 8, 2 * (hl + pl), end, 'ARP')) return;
    const hw = (o: number) => (hl === 6 ? fmtMac(b, o) : toHex(b.subarray(o, o + hl), ':'));
    const pr = (o: number) => (pl === 4 ? fmtIPv4(b, o) : toHex(b.subarray(o, o + pl), ':'));
    const sha = off + 8;
    const spa = sha + hl;
    const tha = spa + pl;
    const tpa = tha + hl;
    this.field(l, T('f.senderMac'), hw(sha), sha, hl);
    this.field(l, T('f.senderIp'), pr(spa), spa, pl);
    this.field(l, T('f.targetMac'), hw(tha), tha, hl);
    this.field(l, T('f.targetIp'), pr(tpa), tpa, pl);
    if (op === 1) this.flow = T('sum.whoHas', { tpa: pr(tpa), spa: pr(spa) });
    else if (op === 2) this.flow = T('sum.isAt', { spa: pr(spa), sha: hw(sha) });
    else this.flow = `${ops[op] ?? ''} ${pr(spa)} → ${pr(tpa)}`.trim();
    if (tpa + pl < end) this.rest(this.layer(T('layer.padding')), tpa + pl, end);
  }

  // ---------- network layers ----------

  ipv4(off: number, end: number): void {
    const l = this.layer('IPv4');
    const b = this.b;
    if (!this.has(off, 20, end, 'IPv4')) return this.rest(l, off, end);
    const ihl = (b[off]! & 15) * 4;
    const total = u16be(b, off + 2);
    this.field(l, T('f.version'), `${b[off]! >> 4}`, off, 1);
    this.field(l, T('f.headerLen'), `${T('v.bytes', { n: ihl })} (${ihl / 4})`, off, 1);
    const tos = b[off + 1]!;
    const ecn = ['Not-ECT', 'ECT(1)', 'ECT(0)', 'CE'][tos & 3]!;
    this.field(l, 'DSCP', `${tos >> 2}${DSCP[tos >> 2] ? ` (${DSCP[tos >> 2]})` : ''}`, off + 1, 1);
    this.field(l, 'ECN', `${tos & 3} (${ecn})`, off + 1, 1);
    this.field(l, T('f.totalLength'), `${total}`, off + 2, 2);
    this.field(l, T('f.id'), `${hex(u16be(b, off + 4), 4)} (${u16be(b, off + 4)})`, off + 4, 2);
    const fl = b[off + 6]! >> 5;
    const flags = [fl & 4 ? 'RSV' : '', fl & 2 ? 'DF' : '', fl & 1 ? 'MF' : ''].filter(Boolean);
    this.field(
      l,
      T('f.flags'),
      `${hex(fl, 2)} (${flags.length ? flags.join(', ') : T('v.none')})`,
      off + 6,
      1,
    );
    const fragOff = (u16be(b, off + 6) & 0x1fff) * 8;
    this.field(l, T('f.fragOffset'), `${fragOff}`, off + 6, 2);
    this.field(l, 'TTL', `${b[off + 8]}`, off + 8, 1);
    const proto = b[off + 9]!;
    this.field(l, T('f.protocol'), `${proto} (${IP_PROTOS[proto] ?? T('v.unknown')})`, off + 9, 1);
    if (ihl < 20 || off + ihl > end) {
      this.warn(T('note.badIhl', { ihl }));
      this.field(l, T('f.checksum'), hex(u16be(b, off + 10), 4), off + 10, 2);
      this.field(l, T('f.src'), fmtIPv4(b, off + 12), off + 12, 4);
      this.field(l, T('f.dst'), fmtIPv4(b, off + 16), off + 16, 4);
      return this.rest(this.layer(T('layer.data')), off + 20, end);
    }
    const cs = checkOf(b.subarray(off, off + ihl), 10, null);
    this.field(l, T('f.headerChecksum'), this.checksumValue(cs, 'IPv4'), off + 10, 2);
    const src = fmtIPv4(b, off + 12);
    const dst = fmtIPv4(b, off + 16);
    this.field(l, T('f.src'), src, off + 12, 4);
    this.field(l, T('f.dst'), dst, off + 16, 4);
    if (ihl > 20) this.ipv4Options(l, off + 20, off + ihl);
    let pend = end;
    let whole = true;
    if (total < ihl) this.warn(T('note.badTotal', { total, ihl }));
    else if (off + total > end) {
      this.warn(T('note.ipTruncated', { total, have: end - off }));
      whole = false;
    } else pend = off + total;
    const mf = (fl & 1) !== 0;
    if (fragOff > 0 || mf) {
      whole = false;
      this.warn(T('note.fragment', { offset: fragOff }));
    }
    const ctx: L3 = {
      v6: false,
      src,
      dst,
      whole,
      pseudo: (p, n) => {
        const ph = new Uint8Array(12);
        ph.set(b.subarray(off + 12, off + 20), 0);
        ph[9] = p;
        ph[10] = n >> 8;
        ph[11] = n & 255;
        return ph;
      },
    };
    const at = off + ihl;
    if (fragOff > 0) return this.rest(this.layer(T('layer.fragment')), at, pend);
    this.upper(proto, at, pend, ctx);
  }

  ipv4Options(l: Layer, from: number, to: number): void {
    const b = this.b;
    let o = from;
    for (let n = 0; o < to && n < MAX_LIST; n++) {
      const k = b[o]!;
      const name = IPV4_OPTS[k] ?? `${T('v.option')} ${k}`;
      if (k === 0 || k === 1) {
        this.field(l, T('f.option'), name, o, 1);
        if (k === 0) break;
        o++;
        continue;
      }
      const len = o + 1 < to ? b[o + 1]! : 0;
      if (len < 2 || o + len > to) {
        this.field(l, T('f.option'), `${name} (${T('v.invalid')})`, o, to - o);
        break;
      }
      this.field(l, T('f.option'), `${name}, ${T('v.bytes', { n: len })}`, o, len);
      o += len;
    }
  }

  ipv6(off: number, end: number): void {
    const l = this.layer('IPv6');
    const b = this.b;
    if (!this.has(off, 40, end, 'IPv6')) return this.rest(l, off, end);
    const w = u32be(b, off);
    this.field(l, T('f.version'), `${b[off]! >> 4}`, off, 1);
    this.field(l, T('f.trafficClass'), hex((w >>> 20) & 255), off, 2);
    this.field(l, T('f.flowLabel'), hex(w & 0xfffff, 5), off + 1, 3);
    const plen = u16be(b, off + 4);
    this.field(l, T('f.payloadLength'), `${plen}`, off + 4, 2);
    let nh = b[off + 6]!;
    this.field(l, T('f.nextHeader'), `${nh} (${IP_PROTOS[nh] ?? T('v.unknown')})`, off + 6, 1);
    this.field(l, T('f.hopLimit'), `${b[off + 7]}`, off + 7, 1);
    const src = fmtIPv6(b, off + 8);
    const dst = fmtIPv6(b, off + 24);
    this.field(l, T('f.src'), src, off + 8, 16);
    this.field(l, T('f.dst'), dst, off + 24, 16);
    let pend = end;
    let whole = true;
    if (off + 40 + plen > end) {
      this.warn(T('note.ipTruncated', { total: plen + 40, have: end - off }));
      whole = false;
    } else pend = off + 40 + plen;
    let at = off + 40;
    // Extension headers.
    for (let n = 0; n < 8; n++) {
      if (nh !== 0 && nh !== 43 && nh !== 44 && nh !== 60 && nh !== 51) break;
      const name = IP_PROTOS[nh] ?? '';
      const e = this.layer(`IPv6 ${name}`);
      if (!this.has(at, 8, pend, name)) return this.rest(e, at, pend);
      const next = b[at]!;
      this.field(e, T('f.nextHeader'), `${next} (${IP_PROTOS[next] ?? T('v.unknown')})`, at, 1);
      let size = (b[at + 1]! + 1) * 8;
      if (nh === 51) size = (b[at + 1]! + 2) * 4;
      if (nh === 44) {
        size = 8;
        const fo = u16be(b, at + 2);
        this.field(e, T('f.fragOffset'), `${(fo >> 3) * 8}`, at + 2, 2);
        this.field(e, 'M', `${fo & 1}`, at + 2, 2);
        this.field(e, T('f.id'), hex(u32be(b, at + 4), 8), at + 4, 4);
        if (fo >> 3 > 0 || fo & 1) whole = false;
      } else {
        this.field(e, T('f.headerLen'), T('v.bytes', { n: size }), at + 1, 1);
        if (nh === 43) {
          this.field(e, T('f.routingType'), `${b[at + 2]}`, at + 2, 1);
          this.field(e, T('f.segmentsLeft'), `${b[at + 3]}`, at + 3, 1);
        }
        if (nh === 51) this.field(e, 'SPI', hex(u32be(b, at + 4), 8), at + 4, 4);
        if (at + size <= pend && size > 2)
          this.field(e, T('f.data'), `${T('v.bytes', { n: size - 2 })}`, at + 2, size - 2);
      }
      if (at + size > pend) {
        this.warn(T('note.truncated', { layer: name, need: size, have: pend - at }));
        return;
      }
      if (nh === 44 && u16be(b, at + 2) >> 3 > 0) {
        return this.rest(this.layer(T('layer.fragment')), at + size, pend);
      }
      at += size;
      nh = next;
    }
    const ctx: L3 = {
      v6: true,
      src,
      dst,
      whole,
      pseudo: (p, n) => {
        const ph = new Uint8Array(40);
        ph.set(b.subarray(off + 8, off + 40), 0);
        ph[32] = (n >>> 24) & 255;
        ph[33] = (n >>> 16) & 255;
        ph[34] = (n >>> 8) & 255;
        ph[35] = n & 255;
        ph[39] = p;
        return ph;
      },
    };
    this.upper(nh, at, pend, ctx);
  }

  upper(proto: number, off: number, end: number, ctx: L3): void {
    if (proto === 6) this.tcp(off, end, ctx);
    else if (proto === 17) this.udp(off, end, ctx);
    else if (proto === 1 && !ctx.v6) this.icmp(off, end, ctx);
    else if (proto === 58 && ctx.v6) this.icmp6(off, end, ctx);
    else if (proto === 4) this.ipv4(off, end);
    else if (proto === 41) this.ipv6(off, end);
    else if (proto === 47) this.gre(off, end);
    else this.raw(off, end);
  }

  gre(off: number, end: number): void {
    const l = this.layer('GRE');
    if (!this.has(off, 4, end, 'GRE')) return this.rest(l, off, end);
    const fl = u16be(this.b, off);
    const names = [fl & 0x8000 ? 'C' : '', fl & 0x2000 ? 'K' : '', fl & 0x1000 ? 'S' : ''].filter(
      Boolean,
    );
    this.field(l, T('f.flags'), `${hex(fl, 4)} (${names.join(', ') || T('v.none')})`, off, 2);
    const et = u16be(this.b, off + 2);
    this.field(
      l,
      T('f.protocol'),
      `${hex(et, 4)} (${ETHERTYPES[et] ?? T('v.unknown')})`,
      off + 2,
      2,
    );
    let at = off + 4;
    if (fl & 0x8000) at += 4;
    if (fl & 0x2000) {
      if (this.has(at, 4, end, 'GRE')) this.field(l, 'Key', hex(u32be(this.b, at), 8), at, 4);
      at += 4;
    }
    if (fl & 0x1000) {
      if (this.has(at, 4, end, 'GRE'))
        this.field(l, T('f.sequence'), `${u32be(this.b, at)}`, at, 4);
      at += 4;
    }
    if (at > end) return;
    this.byEtherType(et, at, end);
  }

  // ---------- ICMP ----------

  icmp(off: number, end: number, ctx: L3): void {
    const l = this.layer('ICMP');
    const b = this.b;
    if (!this.has(off, 8, end, 'ICMP')) return this.rest(l, off, end);
    const type = b[off]!;
    const code = b[off + 1]!;
    this.field(l, T('f.type'), `${type} (${ICMP_TYPES[type] ?? T('v.unknown')})`, off, 1);
    const cn = ICMP_CODES[type]?.[code];
    this.field(l, T('f.code'), cn ? `${code} (${cn})` : `${code}`, off + 1, 1);
    const cs = ctx.whole ? checkOf(b.subarray(off, end), 2, null) : null;
    this.field(l, T('f.checksum'), this.checksumValue(cs, 'ICMP'), off + 2, 2);
    this.flow = `${ctx.src} → ${ctx.dst} ${ICMP_TYPES[type] ?? ''}`.trim();
    if (type === 0 || type === 8) {
      this.field(l, T('f.id'), `${hex(u16be(b, off + 4), 4)} (${u16be(b, off + 4)})`, off + 4, 2);
      this.field(l, T('f.sequence'), `${u16be(b, off + 6)}`, off + 6, 2);
      this.rest(this.layer(T('layer.data')), off + 8, end);
      return;
    }
    if (type === 5) this.field(l, T('f.gateway'), fmtIPv4(b, off + 4), off + 4, 4);
    else if (type === 3 && code === 4) this.field(l, 'MTU', `${u16be(b, off + 6)}`, off + 6, 2);
    else this.field(l, T('f.unused'), hex(u32be(b, off + 4), 8), off + 4, 4);
    if ([3, 4, 5, 11, 12].includes(type)) this.embedded4(l, off + 8, end);
  }

  embedded4(l: Layer, off: number, end: number): void {
    const b = this.b;
    if (end - off < 20 || b[off]! >> 4 !== 4) return;
    const ihl = (b[off]! & 15) * 4;
    const proto = b[off + 9]!;
    let txt = `IPv4 ${fmtIPv4(b, off + 12)} → ${fmtIPv4(b, off + 16)}, ${IP_PROTOS[proto] ?? proto}`;
    if ((proto === 6 || proto === 17) && end - off >= ihl + 4) {
      txt += `, ${u16be(b, off + ihl)} → ${u16be(b, off + ihl + 2)}`;
    }
    this.field(l, T('f.original'), txt, off, end - off);
  }

  icmp6(off: number, end: number, ctx: L3): void {
    const l = this.layer('ICMPv6');
    const b = this.b;
    if (!this.has(off, 4, end, 'ICMPv6')) return this.rest(l, off, end);
    const type = b[off]!;
    const code = b[off + 1]!;
    this.field(l, T('f.type'), `${type} (${ICMP6_TYPES[type] ?? T('v.unknown')})`, off, 1);
    const cn = ICMP6_CODES[type]?.[code];
    this.field(l, T('f.code'), cn ? `${code} (${cn})` : `${code}`, off + 1, 1);
    const cs = ctx.whole ? checkOf(b.subarray(off, end), 2, ctx.pseudo(58, end - off)) : null;
    this.field(l, T('f.checksum'), this.checksumValue(cs, 'ICMPv6'), off + 2, 2);
    this.flow = `${ctx.src} → ${ctx.dst} ${ICMP6_TYPES[type] ?? ''}`.trim();
    const at = off + 4;
    if (type === 128 || type === 129) {
      if (!this.has(at, 4, end, 'ICMPv6')) return;
      this.field(l, T('f.id'), `${hex(u16be(b, at), 4)} (${u16be(b, at)})`, at, 2);
      this.field(l, T('f.sequence'), `${u16be(b, at + 2)}`, at + 2, 2);
      this.rest(this.layer(T('layer.data')), at + 4, end);
    } else if (type === 2) {
      if (this.has(at, 4, end, 'ICMPv6')) this.field(l, 'MTU', `${u32be(b, at)}`, at, 4);
    } else if (type === 135 || type === 136 || type === 137) {
      if (!this.has(at, 20, end, 'ICMPv6')) return;
      if (type === 136) {
        const f = b[at]!;
        const names = [f & 0x80 ? 'R' : '', f & 0x40 ? 'S' : '', f & 0x20 ? 'O' : ''].filter(
          Boolean,
        );
        this.field(l, T('f.flags'), `${hex(f)} (${names.join(', ') || T('v.none')})`, at, 1);
      } else this.field(l, T('f.reserved'), hex(u32be(b, at), 8), at, 4);
      this.field(l, T('f.target'), fmtIPv6(b, at + 4), at + 4, 16);
      if (type === 137 && this.has(at + 20, 16, end, 'ICMPv6')) {
        this.field(l, T('f.destination'), fmtIPv6(b, at + 20), at + 20, 16);
        this.ndpOptions(l, at + 36, end);
      } else if (type !== 137) this.ndpOptions(l, at + 20, end);
      if (type === 135) this.flow = T('sum.ns', { target: fmtIPv6(b, at + 4), src: ctx.src });
      if (type === 136) this.flow = T('sum.na', { target: fmtIPv6(b, at + 4) });
    } else if (type === 133) {
      if (this.has(at, 4, end, 'ICMPv6'))
        this.field(l, T('f.reserved'), hex(u32be(b, at), 8), at, 4);
      this.ndpOptions(l, at + 4, end);
    } else if (type === 134) {
      if (!this.has(at, 12, end, 'ICMPv6')) return;
      this.field(l, T('f.curHopLimit'), `${b[at]}`, at, 1);
      const f = b[at + 1]!;
      const names = [f & 0x80 ? 'M' : '', f & 0x40 ? 'O' : ''].filter(Boolean);
      this.field(l, T('f.flags'), `${hex(f)} (${names.join(', ') || T('v.none')})`, at + 1, 1);
      this.field(l, T('f.routerLifetime'), `${u16be(b, at + 2)} s`, at + 2, 2);
      this.field(l, T('f.reachableTime'), `${u32be(b, at + 4)} ms`, at + 4, 4);
      this.field(l, T('f.retransTimer'), `${u32be(b, at + 8)} ms`, at + 8, 4);
      this.ndpOptions(l, at + 12, end);
    } else if (type >= 1 && type <= 4) {
      if (this.has(at, 4, end, 'ICMPv6')) this.field(l, T('f.unused'), hex(u32be(b, at), 8), at, 4);
      if (end - (at + 4) >= 40 && b[at + 4]! >> 4 === 6) {
        const o = at + 4;
        this.field(
          l,
          T('f.original'),
          `IPv6 ${fmtIPv6(b, o + 8)} → ${fmtIPv6(b, o + 24)}, ${IP_PROTOS[b[o + 6]!] ?? b[o + 6]}`,
          o,
          end - o,
        );
      }
    }
  }

  ndpOptions(l: Layer, from: number, end: number): void {
    const b = this.b;
    let o = from;
    for (let n = 0; o + 2 <= end && n < MAX_LIST; n++) {
      const type = b[o]!;
      const len = b[o + 1]! * 8;
      if (len === 0 || o + len > end) {
        this.warn(T('note.truncated', { layer: 'NDP', need: Math.max(len, 8), have: end - o }));
        return;
      }
      const names: Record<number, string> = {
        1: 'Source link-layer address',
        2: 'Target link-layer address',
        3: 'Prefix information',
        4: 'Redirected header',
        5: 'MTU',
        25: 'RDNSS',
      };
      let v = names[type] ?? `${T('v.option')} ${type}`;
      if ((type === 1 || type === 2) && len === 8) v += `: ${fmtMac(b, o + 2)}`;
      else if (type === 5 && len === 8) v += `: ${u32be(b, o + 4)}`;
      else if (type === 3 && len === 32) v += `: ${fmtIPv6(b, o + 16)}/${b[o + 2]}`;
      this.field(l, T('f.option'), v, o, len);
      o += len;
    }
  }

  // ---------- transport ----------

  portName(map: Record<number, string>, p: number): string {
    return map[p] ? `${p} (${map[p]})` : `${p}`;
  }

  tcp(off: number, end: number, ctx: L3): void {
    const l = this.layer('TCP');
    const b = this.b;
    if (!this.has(off, 20, end, 'TCP')) return this.rest(l, off, end);
    const sp = u16be(b, off);
    const dp = u16be(b, off + 2);
    this.field(l, T('f.srcPort'), this.portName(TCP_PORTS, sp), off, 2);
    this.field(l, T('f.dstPort'), this.portName(TCP_PORTS, dp), off + 2, 2);
    this.field(l, T('f.seq'), `${u32be(b, off + 4)}`, off + 4, 4);
    this.field(l, T('f.ack'), `${u32be(b, off + 8)}`, off + 8, 4);
    const hl = (b[off + 12]! >> 4) * 4;
    this.field(l, T('f.headerLen'), `${T('v.bytes', { n: hl })} (${hl / 4})`, off + 12, 1);
    const fl = b[off + 13]! | ((b[off + 12]! & 1) << 8);
    const names = tcpFlagNames(fl & 0xff) + (fl & 0x100 ? ', NS' : '');
    this.field(l, T('f.flags'), `${hex(fl, 3)} (${names || T('v.none')})`, off + 12, 2);
    this.field(l, T('f.window'), `${u16be(b, off + 14)}`, off + 14, 2);
    const cs = ctx.whole ? checkOf(b.subarray(off, end), 16, ctx.pseudo(6, end - off)) : null;
    this.field(l, T('f.checksum'), this.checksumValue(cs, 'TCP'), off + 16, 2);
    this.field(l, T('f.urgent'), `${u16be(b, off + 18)}`, off + 18, 2);
    const flagList = tcpFlagNames(fl & 0xff);
    const fmtEp = (a: string, p: number) => (ctx.v6 ? `[${a}]:${p}` : `${a}:${p}`);
    this.flow = `${fmtEp(ctx.src, sp)} → ${fmtEp(ctx.dst, dp)}${flagList ? ` [${flagList.replace(/, /g, ', ')}]` : ''}`;
    if (hl < 20 || off + hl > end) {
      this.warn(T('note.badTcpHeader', { len: hl }));
      return;
    }
    if (hl > 20) this.tcpOptions(l, off + 20, off + hl);
    const pay = off + hl;
    if (pay < end) this.application('tcp', sp, dp, pay, end);
  }

  tcpOptions(l: Layer, from: number, to: number): void {
    const b = this.b;
    let o = from;
    for (let n = 0; o < to && n < MAX_LIST; n++) {
      const k = b[o]!;
      if (k === 0) {
        this.field(l, T('f.option'), 'End of options (EOL)', o, 1);
        break;
      }
      if (k === 1) {
        this.field(l, T('f.option'), 'No operation (NOP)', o, 1);
        o++;
        continue;
      }
      const len = o + 1 < to ? b[o + 1]! : 0;
      if (len < 2 || o + len > to) {
        this.field(l, T('f.option'), `${T('v.option')} ${k} (${T('v.invalid')})`, o, to - o);
        break;
      }
      let v: string;
      if (k === 2 && len === 4) v = `Maximum segment size: ${u16be(b, o + 2)}`;
      else if (k === 3 && len === 3) v = `Window scale: ${b[o + 2]} (×${2 ** b[o + 2]!})`;
      else if (k === 4 && len === 2) v = 'SACK permitted';
      else if (k === 5 && len >= 2 && (len - 2) % 8 === 0) {
        const blocks: string[] = [];
        for (let i = o + 2; i < o + len; i += 8) blocks.push(`${u32be(b, i)}-${u32be(b, i + 4)}`);
        v = `SACK: ${blocks.join(', ')}`;
      } else if (k === 8 && len === 10)
        v = `Timestamps: TSval ${u32be(b, o + 2)}, TSecr ${u32be(b, o + 6)}`;
      else v = `${T('v.option')} ${k}, ${T('v.bytes', { n: len })}`;
      this.field(l, T('f.option'), v, o, len);
      o += len;
    }
  }

  udp(off: number, end: number, ctx: L3): void {
    const l = this.layer('UDP');
    const b = this.b;
    if (!this.has(off, 8, end, 'UDP')) return this.rest(l, off, end);
    const sp = u16be(b, off);
    const dp = u16be(b, off + 2);
    const len = u16be(b, off + 4);
    this.field(l, T('f.srcPort'), this.portName(UDP_PORTS, sp), off, 2);
    this.field(l, T('f.dstPort'), this.portName(UDP_PORTS, dp), off + 2, 2);
    this.field(l, T('f.length'), `${len}`, off + 4, 2);
    let uend = end;
    let whole = ctx.whole;
    if (len < 8) this.warn(T('note.badUdpLength', { len }));
    else if (off + len > end) {
      this.warn(T('note.udpTruncated', { len, have: end - off }));
      whole = false;
    } else uend = off + len;
    const stored = u16be(b, off + 6);
    let csv: string;
    if (stored === 0 && !ctx.v6) csv = `${hex(0, 4)} (${T('v.noChecksum')})`;
    else if (!whole) csv = `${hex(stored, 4)} (${T('v.notVerified')})`;
    else
      csv = this.checksumValue(
        checkOf(b.subarray(off, uend), 6, ctx.pseudo(17, uend - off)),
        'UDP',
      );
    this.field(l, T('f.checksum'), csv, off + 6, 2);
    const fmtEp = (a: string, p: number) => (ctx.v6 ? `[${a}]:${p}` : `${a}:${p}`);
    this.flow = `${fmtEp(ctx.src, sp)} → ${fmtEp(ctx.dst, dp)}`;
    if (off + 8 < uend) this.application('udp', sp, dp, off + 8, uend);
  }

  // ---------- applications ----------

  application(kind: 'tcp' | 'udp', sp: number, dp: number, off: number, end: number): void {
    const b = this.b;
    const isPort = (...ps: number[]) => ps.includes(sp) || ps.includes(dp);
    if (kind === 'tcp' && HTTP_METHODS.some((m) => startsWith(b, off, `${m} `)))
      return this.http(off, end);
    if (startsWith(b, off, 'HTTP/1.') || startsWith(b, off, 'HTTP/2')) return this.http(off, end);
    if (isPort(53, 5353) && this.dns(off, end, kind === 'tcp')) return;
    if (kind === 'udp' && isPort(67, 68) && this.dhcp(off, end)) return;
    this.raw(off, end);
  }

  dns(off: number, end: number, tcp: boolean): boolean {
    const b = this.b;
    let at = off;
    if (tcp) {
      if (end - off < 2 || u16be(b, off) > end - off - 2) return false;
      at = off + 2;
    }
    const msg = parseDns(b.subarray(at, end));
    if (!msg) return false;
    const l = this.layer('DNS');
    if (tcp) this.field(l, T('f.length'), `${u16be(b, off)}`, off, 2);
    this.field(l, T('f.xid'), hex(msg.id, 4), at, 2);
    const flags = u16be(b, at + 2);
    this.field(
      l,
      T('f.flags'),
      `${hex(flags, 4)} (${msg.response ? T('v.response') : T('v.query')}, opcode ${msg.opcode}, ${dnsRcodeName(msg.rcode)})`,
      at + 2,
      2,
    );
    this.field(l, T('f.questions'), `${u16be(b, at + 4)}`, at + 4, 2);
    this.field(l, T('f.answers'), `${u16be(b, at + 6)}`, at + 6, 2);
    this.field(l, T('f.authority'), `${u16be(b, at + 8)}`, at + 8, 2);
    this.field(l, T('f.additional'), `${u16be(b, at + 10)}`, at + 10, 2);
    for (const q of msg.questions.slice(0, MAX_LIST)) {
      this.field(l, T('f.question'), `${q.name} ${dnsTypeName(q.type)}`, -1, 0);
    }
    for (const a of msg.answers.slice(0, MAX_LIST)) {
      this.field(
        l,
        T('f.answer'),
        `${a.name} ${dnsTypeName(a.type)} TTL ${a.ttl}: ${a.data}`,
        -1,
        0,
      );
    }
    return true;
  }

  http(off: number, end: number): void {
    const b = this.b;
    const l = this.layer('HTTP');
    let o = off;
    let first = true;
    let bodyAt = end;
    for (let n = 0; o < end && n < 200; n++) {
      let e = o;
      while (e < end && b[e] !== 0x0a) e++;
      const lineEnd = e > o && b[e - 1] === 0x0d ? e - 1 : e;
      const line = latin(b, o, lineEnd);
      const next = Math.min(e + 1, end);
      if (line === '') {
        bodyAt = next;
        break;
      }
      if (first) {
        first = false;
        const parts = line.split(' ');
        if (line.startsWith('HTTP/')) {
          this.field(l, T('f.version'), parts[0]!, o, parts[0]!.length);
          this.field(l, T('f.status'), parts[1] ?? '', o, line.length);
          this.field(l, T('f.reason'), parts.slice(2).join(' '), o, line.length);
          this.flow = `${this.flow} ${parts[0]} ${parts[1] ?? ''}`.trim();
        } else {
          this.field(l, T('f.method'), parts[0]!, o, parts[0]!.length);
          this.field(l, T('f.uri'), parts[1] ?? '', o, line.length);
          this.field(l, T('f.version'), parts[2] ?? '', o, line.length);
          this.flow = `${this.flow} ${parts[0]} ${parts[1] ?? ''}`.trim();
        }
      } else {
        const c = line.indexOf(':');
        if (c > 0) this.field(l, line.slice(0, c), line.slice(c + 1).trim(), o, lineEnd - o);
        else this.field(l, T('f.line'), line, o, lineEnd - o);
      }
      o = next;
      if (o >= end) bodyAt = end;
    }
    if (bodyAt < end) this.raw(bodyAt, end);
  }

  dhcp(off: number, end: number): boolean {
    const b = this.b;
    if (end - off < 236) return false;
    const op = b[off]!;
    if (op !== 1 && op !== 2) return false;
    const hl = Math.min(b[off + 2]!, 16);
    if (b[off + 1] !== 1 && b[off + 1] !== 6) return false;
    const l = this.layer('DHCP');
    this.field(l, T('f.opcode'), `${op} (${op === 1 ? 'Boot request' : 'Boot reply'})`, off, 1);
    this.field(l, T('f.hwType'), `${b[off + 1]}`, off + 1, 1);
    this.field(l, T('f.hwSize'), `${b[off + 2]}`, off + 2, 1);
    this.field(l, 'Hops', `${b[off + 3]}`, off + 3, 1);
    this.field(l, T('f.xid'), hex(u32be(b, off + 4), 8), off + 4, 4);
    this.field(l, T('f.seconds'), `${u16be(b, off + 8)}`, off + 8, 2);
    const fl = u16be(b, off + 10);
    this.field(
      l,
      T('f.flags'),
      `${hex(fl, 4)} (${fl & 0x8000 ? 'broadcast' : 'unicast'})`,
      off + 10,
      2,
    );
    this.field(l, 'ciaddr', fmtIPv4(b, off + 12), off + 12, 4);
    this.field(l, 'yiaddr', fmtIPv4(b, off + 16), off + 16, 4);
    this.field(l, 'siaddr', fmtIPv4(b, off + 20), off + 20, 4);
    this.field(l, 'giaddr', fmtIPv4(b, off + 24), off + 24, 4);
    this.field(l, 'chaddr', toHex(b.subarray(off + 28, off + 28 + hl), ':'), off + 28, hl);
    const cookie = off + 236;
    if (end - cookie < 4 || u32be(b, cookie) !== 0x63825363) return true;
    this.field(l, T('f.magicCookie'), '63 82 53 63', cookie, 4);
    const MSG = ['', 'Discover', 'Offer', 'Request', 'Decline', 'ACK', 'NAK', 'Release', 'Inform'];
    const NAMES: Record<number, string> = {
      1: 'Subnet mask',
      3: 'Router',
      6: 'DNS server',
      12: 'Host name',
      15: 'Domain name',
      28: 'Broadcast address',
      50: 'Requested IP address',
      51: 'Lease time',
      53: 'Message type',
      54: 'Server identifier',
      55: 'Parameter request list',
      60: 'Vendor class identifier',
      61: 'Client identifier',
    };
    let o = cookie + 4;
    for (let n = 0; o < end && n < MAX_LIST * 2; n++) {
      const k = b[o]!;
      if (k === 0) {
        o++;
        continue;
      }
      if (k === 255) {
        this.field(l, T('f.option'), 'End', o, 1);
        break;
      }
      if (o + 2 > end) break;
      const len = b[o + 1]!;
      if (o + 2 + len > end) break;
      const d = o + 2;
      let v: string;
      if (k === 53 && len === 1) {
        v = `${MSG[b[d]!] ?? b[d]}`;
        this.flow = `DHCP ${MSG[b[d]!] ?? b[d]}`;
      } else if ([1, 3, 6, 28, 50, 54].includes(k) && len >= 4 && len % 4 === 0) {
        const ips: string[] = [];
        for (let i = 0; i < len; i += 4) ips.push(fmtIPv4(b, d + i));
        v = ips.join(', ');
      } else if (k === 51 && len === 4) v = `${u32be(b, d)} s`;
      else if ([12, 15, 60].includes(k)) v = printable(latin(b, d, d + len));
      else v = toHex(b.subarray(d, d + len), ' ');
      this.field(l, T('f.option'), `${NAMES[k] ?? `${T('v.option')} ${k}`}: ${v}`, o, 2 + len);
      o += 2 + len;
    }
    return true;
  }

  // ---------- payload ----------

  /** Data we do not dissect: a small layer plus the bytes for "Send to". */
  raw(off: number, end: number): void {
    if (end <= off) return;
    const l = this.layer(T('layer.data'));
    this.rest(l, off, end);
  }

  rest(l: Layer, off: number, end: number): void {
    if (end <= off) return;
    this.field(l, T('f.data'), T('v.bytes', { n: end - off }), off, end - off);
    this.payload = this.b.slice(off, end);
  }
}

const startsWith = (b: Uint8Array, o: number, s: string): boolean => {
  if (o + s.length > b.length) return false;
  for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false;
  return true;
};

const latin = (b: Uint8Array, from: number, to: number): string => {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(b[i]!);
  return s;
};

/** Valid IPv4 header at offset 0 (version 4, IHL >= 5, checksum correct). */
export function validIPv4At(b: Uint8Array, off: number): boolean {
  if (b.length < off + 20 || b[off]! >> 4 !== 4) return false;
  const ihl = (b[off]! & 15) * 4;
  if (ihl < 20 || b.length < off + ihl || u16be(b, off + 2) < ihl) return false;
  return sum16(b.subarray(off, off + ihl)) === 0xffff;
}

/** IPv6 header at `off` whose payload length fits the data. */
export function validIPv6At(b: Uint8Array, off: number): boolean {
  return b.length >= off + 40 && b[off]! >> 4 === 6 && off + 40 + u16be(b, off + 4) <= b.length;
}

const looksIPv4 = (b: Uint8Array): boolean => b[0]! >= 0x45 && b[0]! <= 0x4f && validIPv4At(b, 0);
const looksIPv6 = (b: Uint8Array): boolean => validIPv6At(b, 0);

/** Dissect one packet. Never throws. */
/** `checksumNotes: false` leaves checksum verdicts to the caller (the frame analyzer has its own). */
export function dissect(
  bytes: Uint8Array,
  start: StartAt = 'auto',
  opts: { checksumNotes?: boolean } = {},
): Dissection {
  const d = new Dissector(bytes, opts.checksumNotes ?? true);
  try {
    d.start(start);
  } catch (e) {
    d.warn(T('note.failed', { message: e instanceof Error ? e.message : String(e) }));
  }
  return { layers: d.layers, notes: d.notes, chain: d.chain, flow: d.flow, payload: d.payload };
}

/** Strict recogniser for detect(): a real Ethernet/IP/ARP frame or a raw IPv4 header. */
export function looksLikePacket(b: Uint8Array): boolean {
  if (b.length < 20) return false;
  if (b[0]! >= 0x45 && b[0]! <= 0x4f && validIPv4At(b, 0)) return true;
  if (b.length < 34) return false;
  let off = 12;
  let et = u16be(b, off);
  if (et === 0x8100) {
    if (b.length < 18) return false;
    off = 16;
    et = u16be(b, off);
  }
  const at = off + 2;
  if (et === 0x0800) return validIPv4At(b, at);
  if (et === 0x86dd) return validIPv6At(b, at);
  if (et === 0x0806) {
    return (
      b.length >= at + 28 &&
      u16be(b, at) === 1 &&
      u16be(b, at + 2) === 0x0800 &&
      b[at + 4] === 6 &&
      b[at + 5] === 4 &&
      (u16be(b, at + 6) === 1 || u16be(b, at + 6) === 2)
    );
  }
  return false;
}
