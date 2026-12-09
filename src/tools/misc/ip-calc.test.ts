import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import tool from './ip-calc';

// Every expected value below comes from Python's `ipaddress` module (ip_network(..., strict=False),
// .reverse_pointer, .exploded, .compressed, int()), computed outside this code.

async function kvs(input: string): Promise<Map<string, string>[]> {
  const out = await tool.run(input, {});
  return out.map((o) => {
    if (o.type !== 'kv') throw new Error('expected kv');
    return new Map(o.entries);
  });
}
const one = async (input: string) => (await kvs(input))[0]!;

describe('IPv4', () => {
  it('192.168.1.10/24', async () => {
    const r = await one('192.168.1.10/24');
    expect(r.get('Network')).toBe('192.168.1.0/24');
    expect(r.get('Netmask')).toBe('255.255.255.0');
    expect(r.get('Wildcard')).toBe('0.0.0.255');
    expect(r.get('Broadcast')).toBe('192.168.1.255');
    expect(r.get('First host')).toBe('192.168.1.1');
    expect(r.get('Last host')).toBe('192.168.1.254');
    expect(r.get('Usable hosts')).toBe('254');
    expect(r.get('Total addresses')).toBe('256');
    expect(r.get('Class (historic)')).toBe('C');
    expect(r.get('Type')).toBe('Private (RFC 1918)');
    expect(r.get('Integer')).toBe('3232235786');
    expect(r.get('Hex')).toBe('0xc0a8010a');
    expect(r.get('Binary (network | host)')).toBe('11000000.10101000.00000001 | 00001010');
    expect(r.get('Octal')).toBe('0300.0250.01.012');
    expect(r.get('IPv4-mapped IPv6')).toBe('::ffff:192.168.1.10 (::ffff:c0a8:10a)');
    expect(r.get('PTR (reverse DNS)')).toBe('10.1.168.192.in-addr.arpa');
  });

  it('accepts a netmask after a space or a slash', async () => {
    for (const s of ['10.0.0.1 255.255.0.0', '10.0.0.1/255.255.0.0', '10.0.0.1 / 255.255.0.0']) {
      const r = await one(s);
      expect(r.get('Network')).toBe('10.0.0.0/16');
      expect(r.get('Broadcast')).toBe('10.0.255.255');
      expect(r.get('Total addresses')).toBe('65536');
      expect(r.get('Wildcard')).toBe('0.0.255.255');
    }
  });

  it('accepts integer, 0x hex and dotted binary', async () => {
    for (const s of ['3232235786', '0xC0A8010A', '11000000.10101000.00000001.00001010']) {
      expect((await one(s)).get('Address')).toBe('192.168.1.10');
    }
  });

  it('handles /31 (RFC 3021) and /32', async () => {
    const p2p = await one('172.16.5.4/31');
    expect(p2p.get('Network')).toBe('172.16.5.4/31');
    expect(p2p.get('Broadcast')).toBe('172.16.5.5');
    expect(p2p.get('First host')).toBe('172.16.5.4');
    expect(p2p.get('Last host')).toBe('172.16.5.5');
    expect(p2p.get('Usable hosts')).toMatch(/^2 /);
    const host = await one('8.8.8.8/32');
    expect(host.get('Usable hosts')).toMatch(/^1 /);
    expect(host.get('First host')).toBe('8.8.8.8');
    expect(host.get('Total addresses')).toBe('1');
    expect(host.get('Type')).toBe('Public');
    expect(host.get('PTR (reverse DNS)')).toBe('8.8.8.8.in-addr.arpa');
  });

  it('handles /0 and a prefix that is not on an octet boundary', async () => {
    const all = await one('0.0.0.0/0');
    expect(all.get('Total addresses')).toBe('4294967296');
    expect(all.get('Broadcast')).toBe('255.255.255.255');
    expect(all.get('Type')).toBe('Unspecified');
    const r = await one('11.22.33.44/13');
    expect(r.get('Network')).toBe('11.16.0.0/13');
    expect(r.get('Netmask')).toBe('255.248.0.0');
    expect(r.get('Broadcast')).toBe('11.23.255.255');
    expect(r.get('Total addresses')).toBe('524288');
    expect(r.get('Binary (network | host)')).toBe('00001011.00010 | 110.00100001.00101100');
  });

  it.each([
    ['100.64.1.1/10', 'Shared address space, CGNAT (100.64.0.0/10)', '100.127.255.255'],
    ['169.254.3.4/16', 'Link-local', '169.254.255.255'],
    ['127.0.0.1/8', 'Loopback', '127.255.255.255'],
    ['192.0.2.7/24', 'Documentation (TEST-NET)', '192.0.2.255'],
    ['224.0.0.1/4', 'Multicast', '239.255.255.255'],
    ['240.0.0.1/4', 'Reserved (class E)', '255.255.255.255'],
    ['255.255.255.255', 'Limited broadcast', '255.255.255.255'],
    ['172.16.5.4', 'Private (RFC 1918)', '172.16.5.4'],
  ])('classifies %s', async (input, type, broadcast) => {
    const r = await one(input);
    expect(r.get('Type')).toBe(type);
    expect(r.get('Broadcast')).toBe(broadcast);
  });

  it('gives the historic class', async () => {
    expect((await one('10.1.1.1')).get('Class (historic)')).toBe('A');
    expect((await one('172.20.1.1')).get('Class (historic)')).toBe('B');
    expect((await one('224.0.0.5')).get('Class (historic)')).toBe('D (multicast)');
    expect((await one('250.0.0.5')).get('Class (historic)')).toBe('E (reserved)');
  });

  it('handles several lines', async () => {
    const r = await kvs('10.0.0.1/8\n\n192.168.0.1/16\n');
    expect(r).toHaveLength(2);
    expect(r[1]!.get('Network')).toBe('192.168.0.0/16');
  });
});

describe('IPv6', () => {
  it('2001:db8:0:0:0:0:0:1/64', async () => {
    const r = await one('2001:db8:0:0:0:0:0:1/64');
    expect(r.get('Expanded')).toBe('2001:0db8:0000:0000:0000:0000:0000:0001');
    expect(r.get('Compressed (RFC 5952)')).toBe('2001:db8::1');
    expect(r.get('Network')).toBe('2001:db8::/64');
    expect(r.get('First address')).toBe('2001:db8::');
    expect(r.get('Last address')).toBe('2001:db8::ffff:ffff:ffff:ffff');
    expect(r.get('Total addresses')).toBe('18446744073709551616 (2^64)');
    expect(r.get('Type')).toBe('Documentation (TEST-NET)');
    expect(r.get('Integer')).toBe('42540766411282592856903984951653826561');
    expect(r.get('Hex')).toBe('0x20010db8000000000000000000000001');
    expect(r.get('PTR (reverse DNS)')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('compresses like RFC 5952 (longest run, first on ties, no single-group ::)', async () => {
    expect((await one('2001:db8:0:1:0:0:0:1')).get('Compressed (RFC 5952)')).toBe(
      '2001:db8:0:1::1',
    );
    expect((await one('1:0:0:2:0:0:0:3')).get('Compressed (RFC 5952)')).toBe('1:0:0:2::3');
    expect((await one('2001:0:4136:e378:8000:63bf:3fff:fdd2')).get('Compressed (RFC 5952)')).toBe(
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    );
    expect((await one('1:0:2:0:3:0:4:0')).get('Compressed (RFC 5952)')).toBe('1:0:2:0:3:0:4:0');
    expect((await one('::/0')).get('Compressed (RFC 5952)')).toBe('::');
    expect((await one('::/0')).get('Total addresses')).toBe(
      '340282366920938463463374607431768211456 (2^128)',
    );
  });

  it.each([
    ['::1', 'Loopback'],
    ['::', 'Unspecified'],
    ['fe80::1/10', 'Link-local'],
    ['fd12:3456:789a::1/48', 'Unique local address, ULA (fc00::/7)'],
    ['2606:4700:4700::1111/32', 'Global unicast'],
    ['ff02::1', 'Multicast, scope: link-local'],
    ['ff0e::1', 'Multicast, scope: global'],
    ['::ffff:192.168.1.1', 'IPv4-mapped (::ffff:0:0/96)'],
    ['2002:c000:204::1/16', '6to4 (2002::/16)'],
    ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'Teredo (2001::/32)'],
  ])('types %s', async (input, type) => {
    expect((await one(input)).get('Type')).toBe(type);
  });

  it('network and range of fe80::1/10 and fd12:3456:789a::1/48', async () => {
    const ll = await one('fe80::1/10');
    expect(ll.get('Network')).toBe('fe80::/10');
    expect(ll.get('Last address')).toBe('febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff');
    expect(ll.get('Total addresses')).toBe('332306998946228968225951765070086144 (2^118)');
    const ula = await one('fd12:3456:789a::1/48');
    expect(ula.get('Network')).toBe('fd12:3456:789a::/48');
    expect(ula.get('Last address')).toBe('fd12:3456:789a:ffff:ffff:ffff:ffff:ffff');
    expect(ula.get('Integer')).toBe('336389205813283084610353874626578219009');
  });

  it('shows the IPv4 carried by mapped, 6to4 and Teredo addresses', async () => {
    const mapped = await one('::ffff:192.168.1.1');
    expect(mapped.get('Compressed (RFC 5952)')).toBe('::ffff:c0a8:101');
    expect(mapped.get('IPv4 inside the address (last 32 bits)')).toBe('192.168.1.1');
    expect(mapped.get('Integer')).toBe('281473913979137');
    expect((await one('2002:c000:204::1/16')).get('IPv4 inside the address (6to4)')).toBe(
      '192.0.2.4',
    );
    const teredo = await one('2001:0:4136:e378:8000:63bf:3fff:fdd2');
    expect(teredo.get('Teredo server IPv4')).toBe('65.54.227.120');
    expect(teredo.get('Teredo client IPv4 (obfuscated, decoded)')).toBe('192.0.2.45');
  });

  it('strips a zone id', async () => {
    expect((await one('fe80::1%eth0')).get('Compressed (RFC 5952)')).toBe('fe80::1');
  });
});

describe('errors', () => {
  const fails = async (input: string, re: RegExp) => {
    await expect(Promise.resolve().then(() => tool.run(input, {}))).rejects.toThrow(re);
    await expect(Promise.resolve().then(() => tool.run(input, {}))).rejects.toBeInstanceOf(
      ToolError,
    );
  };
  it('rejects a non-contiguous netmask', async () => {
    await fails('10.0.0.1 255.0.255.0', /not contiguous/);
  });
  it('rejects prefixes out of range', async () => {
    await fails('10.0.0.1/33', /IPv4 prefix/);
    await fails('::1/129', /IPv6 prefix/);
  });
  it('rejects bad addresses with the line number', async () => {
    await fails('10.0.0.1\n256.1.1.1', /Line 2/);
    await fails('1.2.3', /valid IPv4/);
    await fails('1.2.3.4.5', /valid IPv4/);
    await fails('1:2:3', /valid IPv4 or IPv6/);
    await fails('1::2::3', /valid IPv4 or IPv6/);
    await fails('010.0.0.1', /valid IPv4/);
    await fails('4294967296', /valid IPv4/);
    await fails('1.2.3.4 5.6.7.8 9.9.9.9', /not "address"/);
    await fails('', /one IP address/);
  });
  it('bounds the number of lines', async () => {
    await fails(Array.from({ length: 201 }, () => '1.1.1.1').join('\n'), /Too many lines/);
  });
});

describe('detect', () => {
  const score = (text: string) => tool.detect?.({ text, bytes: new Uint8Array() })?.score ?? null;
  it('claims addresses', () => {
    expect(score('192.168.1.10/24')).toBe(0.75);
    expect(score('10.0.0.1 255.255.0.0')).toBe(0.75);
    expect(score('192.168.1.10')).toBe(0.5);
    expect(score('2001:db8::1/64')).toBe(0.75);
    expect(score('2001:db8::1')).toBe(0.5);
    expect(score('::ffff:192.168.1.1')).toBe(0.5);
  });
  it('ignores everything that only looks like one', () => {
    for (const s of [
      '1.2.3',
      '1.2.3.4.5',
      '256.1.1.1',
      'aa:bb:cc:dd:ee:ff',
      'AA-BB-CC-DD-EE-FF',
      '10:30:00',
      '2024-01-15',
      '2024.01.15',
      '12/25/2024',
      '3232235786',
      '0xC0A8010A',
      'deadbeef',
      '1.2.3.4/33',
      '10.0.0.1 255.0.255.0',
      '1.2.3.4\n5.6.7.8',
      'v1.2.3.4',
      'hello world',
      '12:34',
      '',
    ]) {
      expect(score(s), s).toBeNull();
    }
  });
});
