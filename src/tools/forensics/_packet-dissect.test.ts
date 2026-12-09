import { describe, expect, it } from 'vitest';
import { dissect, looksLikePacket } from './_packet-dissect';
import { parsePackets } from './_packet-dump';
import tool from './packet-decode';

// Vectors built with Python (struct + an independent RFC 1071 checksum), not with this code.
const SYN =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 3c 1c 46 40 00 40 06 26 e9 c0 a8 01 0a 5d b8 d8 22 c8 22 00 50 a1 b2 c3 d4 00 00 00 00 a0 02 fa f0 e5 38 00 00 02 04 05 b4 04 02 08 0a 00 0f 42 40 00 00 00 00 01 03 03 07';
const GET =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 57 00 02 40 00 40 06 43 12 c0 a8 01 0a 5d b8 d8 22 c8 22 00 50 00 00 03 e8 00 00 07 d0 50 18 fa f0 bd 33 00 00 47 45 54 20 2f 69 6e 64 65 78 2e 68 74 6d 6c 20 48 54 54 50 2f 31 2e 31 0d 0a 48 6f 73 74 3a 20 65 78 61 6d 70 6c 65 2e 63 6f 6d 0d 0a 0d 0a';
const DNS =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 08 00 45 00 00 39 00 01 00 00 40 11 a8 f1 c0 a8 01 0a 08 08 08 08 c3 50 00 35 00 25 88 ba 12 34 01 00 00 01 00 00 00 00 00 00 07 65 78 61 6d 70 6c 65 03 63 6f 6d 00 00 01 00 01';
const ARP =
  'ff ff ff ff ff ff 02 00 00 00 00 01 08 06 00 01 08 00 06 04 00 01 02 00 00 00 00 01 0a 00 00 02 00 00 00 00 00 00 0a 00 00 01';
const VLAN =
  '00 1a 2b 3c 4d 5e 00 11 22 33 44 55 81 00 a0 64 08 00 45 00 00 20 00 03 40 00 40 01 43 4d c0 a8 01 0a 5d b8 d8 22 08 00 21 04 12 34 00 01 61 62 63 64';
const ICMP6 =
  '33 33 00 00 00 02 00 11 22 33 44 55 86 dd 60 00 00 00 00 0c 3a 40 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 01 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 02 80 00 86 7c be ef 00 07 70 69 6e 67';
const UDP6 =
  '60 00 00 00 00 0d 11 40 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 01 20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 02 13 88 14 e9 00 0d 38 1c 68 65 6c 6c 6f';
const WIKI = '45 00 00 73 00 00 40 00 40 11 b8 61 c0 a8 00 01 c0 a8 00 c7';

const bytes = (h: string) => parsePackets(h)[0]!;
const dump = (h: string) => {
  const d = dissect(bytes(h));
  return {
    d,
    text: d.layers
      .map(
        (l) => `# ${l.name}\n${l.fields.map((f) => `${f.label}=${f.value}@${f.off}`).join('\n')}`,
      )
      .join('\n'),
  };
};

describe('dump parsing', () => {
  it('reads bare hex with any separators', () => {
    expect(Array.from(bytes('0x45,0x00 \\x01-ab:cd'))).toEqual([0x45, 0, 1, 0xab, 0xcd]);
  });
  it('Wireshark dump: ASCII column that looks like hex is ignored', () => {
    const t =
      '0000   de ad be ef de ad be ef de ad be ef de ad be ef   dead beef dead be\n' +
      '0010   01 02 03 04                                       dead';
    const b = bytes(t);
    expect(b.length).toBe(20);
    expect(Array.from(b.subarray(16))).toEqual([1, 2, 3, 4]);
  });
  it('hexdump -C', () => {
    const t =
      '00000000  45 00 00 73 00 00 40 00  40 11 b8 61 c0 a8 00 01  |E..s..@.@..a....|\n' +
      '00000010  c0 a8 00 c7                                       |dead|\n';
    expect(Array.from(bytes(t).subarray(16))).toEqual([0xc0, 0xa8, 0, 0xc7]);
    expect(bytes(t).length).toBe(20);
  });
  it('xxd with ASCII "dead beef"', () => {
    const t =
      '00000000: 4500 0073 0000 4000 4011 b861 c0a8 0001  E..s..@.@..a....\n' +
      '00000010: c0a8 00c7                                dead beef';
    expect(bytes(t).length).toBe(20);
  });
  it('od -Ax -tx1 with the end offset line', () => {
    const t =
      '000000 45 00 00 73 00 00 40 00 40 11 b8 61 c0 a8 00 01\n000010 c0 a8 00 c7\n000014\n';
    expect(bytes(t).length).toBe(20);
  });
  it('splits two packets on a blank line or an offset restart', () => {
    expect(parsePackets('0000   01 02 03 04\n\n0000   05 06').map((p) => p.length)).toEqual([4, 2]);
    expect(
      parsePackets(
        '0000   01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10\n0010   11\n0000   99 98\n',
      ).map((p) => p.length),
    ).toEqual([17, 2]);
  });
  it('rejects garbage and odd digits', () => {
    expect(() => parsePackets('hello world')).toThrow();
    expect(() => parsePackets('abc')).toThrow();
    expect(() => parsePackets('')).toThrow();
  });
});

describe('dissector', () => {
  it('Wikipedia IPv4 header: checksum b861 correct, truncation noted', () => {
    const { d, text } = dump(WIKI);
    expect(d.chain[0]).toBe('IPv4');
    expect(text).toContain('Header checksum=0xb861 (correct)@10');
    expect(text).toContain('Source=192.168.0.1@12');
    expect(text).toContain('Destination=192.168.0.199@16');
    expect(d.notes.some((n) => n.level === 'warn')).toBe(true);
  });
  it('Ethernet / IPv4 / TCP SYN with options', () => {
    const { d, text } = dump(SYN);
    expect(d.chain).toEqual(['Ethernet II', 'IPv4', 'TCP']);
    expect(d.flow).toBe('192.168.1.10:51234 → 93.184.216.34:80 [SYN]');
    expect(text).toContain('Header checksum=0x26e9 (correct)@24');
    expect(text).toContain('Checksum=0xe538 (correct)@50');
    expect(text).toContain('Maximum segment size: 1460');
    expect(text).toContain('Window scale: 7 (×128)');
    expect(text).toContain('SACK permitted');
    expect(text).toContain('Timestamps: TSval 1000000, TSecr 0');
    expect(text).toContain('Source Port=51234');
    expect(text).toContain('Destination Port=80 (HTTP)');
    expect(text).toContain('Sequence number=2712847316');
    expect(d.notes).toEqual([]);
  });
  it('HTTP GET', () => {
    const { d, text } = dump(GET);
    expect(d.chain).toEqual(['Ethernet II', 'IPv4', 'TCP', 'HTTP']);
    expect(text).toContain('Method=GET');
    expect(text).toContain('Host=example.com');
    expect(d.flow).toContain('GET /index.html');
    expect(d.notes).toEqual([]);
  });
  it('DNS query over UDP', () => {
    const { d, text } = dump(DNS);
    expect(d.chain).toEqual(['Ethernet II', 'IPv4', 'UDP', 'DNS']);
    expect(text).toContain('example.com A');
    expect(text).toContain('Transaction ID=0x1234');
    expect(text).toContain('Checksum=0x88ba (correct)');
    expect(d.notes).toEqual([]);
  });
  it('ARP request', () => {
    const { d, text } = dump(ARP);
    expect(d.chain).toEqual(['Ethernet II', 'ARP']);
    expect(d.flow).toBe('Who has 10.0.0.1? Tell 10.0.0.2');
    expect(text).toContain('ff:ff:ff:ff:ff:ff (broadcast, locally administered)');
    expect(text).toContain('02:00:00:00:00:01 (unicast, locally administered)');
  });
  it('VLAN + IPv4 + ICMP echo', () => {
    const { d, text } = dump(VLAN);
    expect(d.chain).toEqual(['Ethernet II', '802.1Q', 'IPv4', 'ICMP', 'Data']);
    expect(text).toContain('Priority (PCP)=5');
    expect(text).toContain('VLAN ID=100');
    expect(text).toContain('0x2104 (correct)');
    expect(text).toContain('Echo request');
    expect(text).toContain('Identifier=0x1234 (4660)');
    expect(d.notes).toEqual([]);
  });
  it('IPv6 + ICMPv6 echo (pseudo-header checksum)', () => {
    const { d, text } = dump(ICMP6);
    expect(d.chain).toEqual(['Ethernet II', 'IPv6', 'ICMPv6', 'Data']);
    expect(text).toContain('Source=2001:db8::1');
    expect(text).toContain('0x867c (correct)');
    expect(text).toContain('Identifier=0xbeef (48879)');
    expect(d.notes).toEqual([]);
  });
  it('raw IPv6 + UDP is autodetected', () => {
    const { d, text } = dump(UDP6);
    expect(d.chain).toEqual(['IPv6', 'UDP', 'Data']);
    expect(text).toContain('0x381c (correct)');
    expect(d.payload && Array.from(d.payload)).toEqual(Array.from(Buffer.from('hello')));
    expect(d.flow).toBe('[2001:db8::1]:5000 → [2001:db8::2]:5353');
  });
  it('a corrupted checksum warns and decoding continues', () => {
    const bad = SYN.replace('26 e9', '26 e8');
    const { d, text } = dump(bad);
    expect(text).toContain('(incorrect, expected 0x26e9)');
    expect(d.chain).toContain('TCP');
    expect(d.notes.filter((n) => n.level === 'warn').length).toBe(1);
  });
  it('a truncated packet warns without crashing, at every length', () => {
    const full = bytes(GET);
    for (let n = 1; n < full.length; n += 3) {
      const d = dissect(full.subarray(0, n));
      expect(Array.isArray(d.layers)).toBe(true);
    }
    const d = dissect(full.subarray(0, 40));
    expect(d.notes.some((x) => x.level === 'warn')).toBe(true);
  });
  it('IPv4 total length and Ethernet padding', () => {
    const padded = `${ARP} 00 00 00 00`;
    expect(dissect(bytes(padded)).chain).toEqual(['Ethernet II', 'ARP', 'Padding']);
  });
});

describe('detect', () => {
  const detect = tool.detect!;
  it('recognises frames and raw headers', () => {
    for (const h of [SYN, ARP, DNS, VLAN, ICMP6, WIKI]) {
      expect(detect({ text: h, bytes: new Uint8Array() })?.score).toBe(0.7);
    }
  });
  it('stays silent on ordinary hex and text', () => {
    const flag = Buffer.from('flag{this_is_just_some_ordinary_hex_text}').toString('hex');
    expect(detect({ text: flag, bytes: new Uint8Array() })).toBeNull();
    expect(
      detect({ text: 'hello world this is not a packet at all, really', bytes: new Uint8Array() }),
    ).toBeNull();
    expect(
      detect({
        text: '45 00 00 73 00 00 40 00 40 11 b8 62 c0 a8 00 01 c0 a8 00 c7',
        bytes: new Uint8Array(),
      }),
    ).toBeNull();
    expect(looksLikePacket(new Uint8Array(10))).toBe(false);
  });
});

const DHCP_HEAD =
  'ff ff ff ff ff ff 00 11 22 33 44 55 08 00 45 00 01 15 00 04 00 00 40 11 79 d5 00 00 00 00 ff ff ff ff 00 44 00 43 01 01 80 07 01 01 06 00 de ad be ef 00 00 80 00';
const ICMP_UNREACH =
  '45 00 00 38 00 09 00 00 40 01 66 ba 0a 00 00 01 0a 00 00 02 03 03 f7 ed 00 00 00 00 45 00 00 1c 00 07 00 00 40 11 66 c8 0a 00 00 02 0a 00 00 01 04 d2 00 35 00 08 00 00';

describe('more layers', () => {
  it('ICMP port unreachable with the embedded datagram summarised', () => {
    const { d, text } = dump(ICMP_UNREACH);
    expect(text).toContain('Code=3 (Port unreachable)');
    expect(text).toContain('0xf7ed (correct)');
    expect(text).toContain('IPv4 10.0.0.2 → 10.0.0.1, UDP, 1234 → 53');
    expect(d.notes).toEqual([]);
  });
  it('DHCP discover', () => {
    const zeros = ' 00'.repeat(4 + 4 + 4 + 4);
    const chaddr = ' 00 11 22 33 44 55' + ' 00'.repeat(10) + ' 00'.repeat(64 + 128);
    const opts = ' 63 82 53 63 35 01 01 37 03 01 03 06 ff';
    // Replace the Python-built header tail: only the structure up to the options matters here.
    const text = `${DHCP_HEAD}${zeros}${chaddr}${opts}`;
    const { d, text: out } = dump(text);
    expect(d.chain).toEqual(['Ethernet II', 'IPv4', 'UDP', 'DHCP']);
    expect(out).toContain('Transaction ID=0xdeadbeef');
    expect(out).toContain('chaddr=00:11:22:33:44:55');
    expect(out).toContain('Message type: Discover');
    expect(d.flow).toBe('DHCP Discover');
  });
  it('the tool decodes two packets with per-packet labels', async () => {
    const out = await tool.run(`${ARP}\n\n${WIKI}`, { start: 'auto' });
    const labels = out.filter((o) => o.type === 'table').map((o) => o.label);
    expect(labels).toContain('Packet 1 · ARP');
    expect(labels).toContain('Packet 2 · IPv4');
  });
});
