import { defineTool, select } from '../../core/define';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { printable } from './_pcap-addr';
import { dissect, looksLikePacket, type StartAt } from './_packet-dissect';
import { parsePackets } from './_packet-dump';

const T = toolT('packet-decode');

const SHOWN_PAYLOAD = 4096;

/** Hex of a frame, as pasted from Wireshark's "Copy as Hex Dump" (offsets, 16 per line). */
const SYN_FRAME =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 3c 1c 46 40 00 40 06 26 e9 c0 a8 01 0a 5d b8 d8 22 c8 22 00 50 a1 b2 c3 d4 00 00 00 00 a0 02 fa f0 e5 38 00 00 02 04 05 b4 04 02 08 0a 00 0f 42 40 00 00 00 00 01 03 03 07';

export default defineTool({
  id: 'packet-decode',
  name: 'Packet / frame decoder',
  category: 'forensics',
  description:
    'Paste a hex dump of a network frame or packet: Ethernet, ARP, IP, ICMP, TCP, UDP, DNS, HTTP, DHCP decoded field by field.',
  tags: [
    'packet decoder',
    'hex packet decoder',
    'packet analyzer',
    'frame decoder',
    'trame ethernet',
    'ethernet frame',
    'wireshark',
    'tcpdump',
    'scapy',
    'dissector',
    'ip header',
    'tcp header',
    'udp',
    'arp',
    'icmp',
    'ipv6',
    'dns',
    'dhcp',
    'vlan',
    'checksum',
    'en-tête ip',
    'paquet',
    'trame',
    'décodeur de paquets',
    'hexdump',
    'xxd',
  ],
  input: 'text',
  placeholder:
    '0000   00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00   (hex, Wireshark / hexdump -C / xxd dump)',
  options: {
    start: select(
      'Starts with',
      [
        { value: 'auto', label: 'Auto' },
        { value: 'ethernet', label: 'Ethernet' },
        { value: 'ip', label: 'IP (v4 / v6)' },
        { value: 'linux-sll', label: 'Linux cooked (SLL)' },
      ],
      'auto',
      { hint: 'Auto: raw IP when the header checksum is valid, otherwise an Ethernet frame.' },
    ),
  },
  examples: [
    {
      label: 'Ethernet / IPv4 / TCP SYN',
      input: SYN_FRAME,
      expect: 'Ethernet II → IPv4 → TCP',
    },
    {
      label: 'ARP request',
      input:
        'ff ff ff ff ff ff 02 00 00 00 00 01 08 06 00 01 08 00 06 04 00 01 02 00 00 00 00 01 0a 00 00 02 00 00 00 00 00 00 0a 00 00 01',
      expect: 'Who has 10.0.0.1? Tell 10.0.0.2',
    },
    {
      label: 'DNS query over UDP',
      input:
        '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 39 00 01 00 00 40 11 a8 f1 c0 a8 01 0a 08 08 08 08 c3 50 00 35 00 25 88 ba 12 34 01 00 00 01 00 00 00 00 00 00 07 65 78 61 6d 70 6c 65 03 63 6f 6d 00 00 01 00 01',
      expect: 'example.com',
    },
    {
      label: 'xxd dump',
      input:
        '00000000: 4500 0073 0000 4000 4011 b861 c0a8 0001  E..s..@.@..a....\n00000010: c0a8 00c7                                ....',
      expect: '192.168.0.199',
    },
  ],
  detect({ text }) {
    if (!text || text.length < 40 || text.length > 20_000) return null;
    try {
      const first = parsePackets(text)[0];
      if (first && looksLikePacket(first)) {
        // Checksum-validated, so near-certain: it must beat Base64/Hex, which also accept any hex text.
        return { score: 0.9, options: { start: 'auto' }, reason: T('detect.packet') };
      }
    } catch {
      return null;
    }
    return null;
  },
  run(input, { start }) {
    const packets = parsePackets(input);
    const out: Output[] = [];
    const multi = packets.length > 1;
    packets.forEach((pkt, i) => {
      const d = dissect(pkt, start as StartAt);
      const prefix = multi ? T('label.packet', { n: i + 1 }) : '';
      const chain = d.chain.filter((c) => c !== T('layer.data') && c !== T('layer.padding'));
      const summary = chain.join(' → ') + (d.flow ? ` · ${d.flow}` : '');
      out.push({
        type: 'note',
        level: 'success',
        text: `${prefix ? `${prefix} · ` : ''}${summary || T('note.nothing')} (${T('v.bytes', { n: pkt.length })})`,
      });
      for (const n of d.notes) out.push({ type: 'note', level: n.level, text: n.text });
      for (const layer of d.layers) {
        out.push({
          type: 'table',
          label: prefix ? `${prefix} · ${layer.name}` : layer.name,
          columns: [T('col.field'), T('col.value'), T('col.offset'), T('col.hex')],
          rows: layer.fields.map((f) => [f.label, f.value, f.off >= 0 ? f.off : '', f.hex]),
        });
      }
      if (d.payload && d.payload.length > 0) {
        const shown = d.payload.subarray(0, SHOWN_PAYLOAD);
        let txt = '';
        for (const c of shown)
          txt += c === 10 || c === 13 ? String.fromCharCode(c) : printable(String.fromCharCode(c));
        out.push({
          type: 'text',
          label: `${prefix ? `${prefix} · ` : ''}${T('label.payloadText')}`,
          value: txt,
        });
        out.push({
          type: 'bytes',
          label: `${prefix ? `${prefix} · ` : ''}${T('label.payloadBytes')}`,
          value: d.payload,
        });
      }
    });
    return out;
  },
});
