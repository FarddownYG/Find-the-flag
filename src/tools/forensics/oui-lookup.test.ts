import { describe, expect, it } from 'vitest';
import oui from './oui-lookup';
import { formatMac, lookupOui, macBits, parseMac, parseOuiTable } from './_oui';

const FIXTURE = [
  '00000c\t24\tCisco\tCISCO SYSTEMS, INC.',
  '080027\t24\tCadmusCo\tCADMUS COMPUTER SYSTEMS',
  '001bc5001000\t36\tOpenrbCo\tOpenRB.com, Direct SIA',
  '001bc5\t24\tConvergi\tConverging Systems Inc.',
  '333300000000\t16\tIPv6mcast',
  'ffffffffffff\t48\tBroadcast',
].join('\n');

const table = parseOuiTable(FIXTURE);

async function run(text: string) {
  const out = await oui.run(text, {});
  return JSON.stringify(out);
}

describe('_oui parsing', () => {
  it('normalises every common MAC spelling to the same 12 nibbles', () => {
    for (const s of ['00:00:0c:12:34:56', '00-00-0c-12-34-56', '0000.0c12.3456', '00000c123456']) {
      expect(parseMac(s)?.hex12).toBe('00000c123456');
    }
  });

  it('accepts a bare OUI and marks it as 24 known bits', () => {
    const m = parseMac('00000c');
    expect(m).toEqual({ hex12: '00000c000000', knownBits: 24, full: false });
  });

  it('rejects non-MAC text and odd lengths', () => {
    expect(parseMac('hello')).toBeNull();
    expect(parseMac('00:00')).toBeNull(); // 2 octets, neither OUI nor MAC
    expect(parseMac('00:00:0c:12')).toBeNull(); // 4 octets
    expect(parseMac('00:00:0c')?.hex12).toBe('00000c000000'); // 3 octets = an OUI
  });
});

describe('lookupOui', () => {
  it('finds the vendor of a classic 24-bit OUI', () => {
    expect(lookupOui(parseMac('00:00:0c:aa:bb:cc')!, table)?.short).toBe('Cisco');
  });

  it('prefers the most specific MA-S (/36) assignment over the parent /24', () => {
    // 00:1b:c5:00:10:0x is inside the /36 block carved out of the 00:1b:c5 /24.
    expect(lookupOui(parseMac('001bc500100a')!, table)?.short).toBe('OpenrbCo');
    // A different sub-range of the same /24 falls back to the parent.
    expect(lookupOui(parseMac('001bc5990000')!, table)?.short).toBe('Convergi');
  });

  it('never claims a sub-OUI for an OUI-only query', () => {
    // Only 24 bits known: must not return the /36 OpenrbCo entry.
    expect(lookupOui(parseMac('001bc5')!, table)?.short).toBe('Convergi');
  });

  it('matches a sub-24-bit block (IPv6 multicast 33:33)', () => {
    expect(lookupOui(parseMac('3333ff0012ab')!, table)?.short).toBe('IPv6mcast');
  });

  it('returns null for an unregistered OUI', () => {
    expect(lookupOui(parseMac('02:ab:cd:ef:00:01')!, table)).toBeNull();
  });
});

describe('macBits', () => {
  it('reads the broadcast, multicast and local bits', () => {
    expect(macBits(parseMac('ffffffffffff')!)).toEqual({
      broadcast: true,
      multicast: true,
      local: true,
    });
    expect(macBits(parseMac('02:00:00:00:00:01')!).local).toBe(true); // bit 1 of first octet
    expect(macBits(parseMac('01:00:5e:00:00:fb')!).multicast).toBe(true); // bit 0 set
    expect(macBits(parseMac('00:00:0c:00:00:01')!)).toEqual({
      broadcast: false,
      multicast: false,
      local: false,
    });
  });

  it('formats a MAC and an OUI', () => {
    expect(formatMac(parseMac('00000c123456')!)).toBe('00:00:0c:12:34:56');
    expect(formatMac(parseMac('00000c')!)).toBe('00:00:0c');
  });
});

describe('oui-lookup tool (real offline table)', () => {
  it('identifies a vendor MAC from the shipped registry', async () => {
    expect(await run('00:00:0c:12:34:56')).toContain('Cisco');
  });

  it('flags the broadcast address', async () => {
    expect(await run('ff:ff:ff:ff:ff:ff')).toContain('Broadcast');
  });

  it('resolves VirtualBox host-only NICs', async () => {
    expect(await run('08:00:27:ab:cd:ef')).toContain('Cadmus');
  });

  it('handles a locally-administered address with no vendor', async () => {
    const out = await run('02:11:22:33:44:55');
    expect(out).toContain('Locally administered'); // not a vendor: the local bit is set
  });

  it('reads several MACs at once, even embedded in key=value text', async () => {
    const out = await run('src=00:00:0c:00:00:01 dst=ff:ff:ff:ff:ff:ff');
    expect(out).toContain('Cisco');
    expect(out).toContain('Broadcast');
  });

  it('rejects input with no MAC', async () => {
    await expect(run('not a mac here')).rejects.toThrow();
  });
});
