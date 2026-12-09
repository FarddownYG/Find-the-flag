/**
 * Frame analyzer: the named byte ranges of a located frame, to say which field a masked byte
 * belongs to. Field names are the protocol's own (Wireshark) terms, like the dissector's layers.
 */
import { k8, type Frame, type Structure } from './_frame-model';

export interface NamedRange {
  name: string;
  off: number;
  len: number;
}

export function fieldsOf(f: Frame, s: Structure): NamedRange[] {
  const out: NamedRange[] = [];
  const add = (name: string, off: number, len: number) => {
    if (off >= 0 && len > 0 && off < f.bytes.length) out.push({ name, off, len });
  };
  if (f.link === 'ethernet') {
    add('Ethernet · Destination MAC', 0, 6);
    add('Ethernet · Source MAC', 6, 6);
  } else if (f.link === 'sll') {
    add('Linux SLL · header', 0, 14);
  }
  s.tags.forEach((t, i) => {
    const tag = s.tags.length > 1 ? (i === 0 ? '802.1ad/Q (outer)' : '802.1Q (inner)') : '802.1Q';
    add(`${tag} · TPID`, t.off, 2);
    add(`${tag} · TCI (PCP/DEI/VLAN ID)`, t.off + 2, 2);
  });
  if (s.etOff >= 0) add('EtherType', s.etOff, 2);
  const l3 = s.l3;
  if (l3?.kind === 'ipv4') {
    const o = l3.off;
    add('IPv4 · Version/IHL', o, 1);
    add('IPv4 · DSCP/ECN', o + 1, 1);
    add('IPv4 · Total Length', o + 2, 2);
    add('IPv4 · Identification', o + 4, 2);
    add('IPv4 · Flags/Fragment Offset', o + 6, 2);
    add('IPv4 · TTL', o + 8, 1);
    add('IPv4 · Protocol', o + 9, 1);
    add('IPv4 · Header Checksum', o + 10, 2);
    add('IPv4 · Source Address', o + 12, 4);
    add('IPv4 · Destination Address', o + 16, 4);
    if (l3.hdrLen > 20) add('IPv4 · Options', o + 20, l3.hdrLen - 20);
  } else if (l3?.kind === 'ipv6') {
    const o = l3.off;
    add('IPv6 · Version/Traffic Class/Flow Label', o, 4);
    add('IPv6 · Payload Length', o + 4, 2);
    add('IPv6 · Next Header', o + 6, 1);
    add('IPv6 · Hop Limit', o + 7, 1);
    add('IPv6 · Source Address', o + 8, 16);
    add('IPv6 · Destination Address', o + 24, 16);
    if (l3.upper > o + 40) add('IPv6 · Extension headers', o + 40, l3.upper - o - 40);
  } else if (l3?.kind === 'arp') {
    const o = l3.off;
    add('ARP · Hardware/Protocol type, sizes', o, 6);
    add('ARP · Opcode', o + 6, 2);
    add('ARP · Sender MAC', o + 8, 6);
    add('ARP · Sender IP', o + 14, 4);
    add('ARP · Target MAC', o + 18, 6);
    add('ARP · Target IP', o + 24, 4);
  }
  const l4 = s.l4;
  if (l4) {
    const o = l4.off;
    if (l4.kind === 'icmp' || l4.kind === 'icmpv6') {
      const p = l4.kind === 'icmp' ? 'ICMP' : 'ICMPv6';
      add(`${p} · Type`, o, 1);
      add(`${p} · Code`, o + 1, 1);
      add(`${p} · Checksum`, o + 2, 2);
      const type = k8(f, o);
      const echo = type === null || [0, 8, 128, 129].includes(type);
      if (echo) {
        add(`${p} · Identifier`, o + 4, 2);
        add(`${p} · Sequence Number`, o + 6, 2);
        add(`${p} · Data`, o + 8, l4.end - o - 8);
      } else add(`${p} · Body`, o + 4, l4.end - o - 4);
    } else if (l4.kind === 'tcp') {
      add('TCP · Source Port', o, 2);
      add('TCP · Destination Port', o + 2, 2);
      add('TCP · Sequence Number', o + 4, 4);
      add('TCP · Acknowledgment Number', o + 8, 4);
      add('TCP · Data Offset/Flags', o + 12, 2);
      add('TCP · Window', o + 14, 2);
      add('TCP · Checksum', o + 16, 2);
      add('TCP · Urgent Pointer', o + 18, 2);
      const doff = k8(f, o + 12);
      const hl = doff === null ? 20 : (doff >> 4) * 4;
      if (hl > 20) add('TCP · Options', o + 20, hl - 20);
      add('TCP · Payload', o + hl, l4.end - o - hl);
    } else {
      add('UDP · Source Port', o, 2);
      add('UDP · Destination Port', o + 2, 2);
      add('UDP · Length', o + 4, 2);
      add('UDP · Checksum', o + 6, 2);
      add('UDP · Payload', o + 8, l4.end - o - 8);
    }
  }
  const end = l3 ? l3.end : -1;
  if (end >= 0 && end < s.dataEnd) add('Padding', end, s.dataEnd - end);
  if (s.fcs) add('Ethernet · FCS', s.fcs.off, 4);
  return out;
}

export function fieldAt(ranges: NamedRange[], off: number): NamedRange | null {
  for (const r of ranges) if (off >= r.off && off < r.off + r.len) return r;
  return null;
}
