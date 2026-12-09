import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import { resultToText } from '../../core/result-text';
import type { Output } from '../../core/types';
import { utf8Encode } from '../../lib/bytes';
import { FX } from './_frame-fixtures';
import { fcsValid, solveFcs, type Frame } from './_frame-model';
import tool from './frame-analyzer';
import packetDecode from './packet-decode';

// Expected values come from scripts/gen-frame-fixtures.mjs, which builds the frames with its own
// checksum code and Node's zlib.crc32, not with the analyzer's.

type Opts = {
  fcs?: 'auto' | 'present' | 'absent';
  start?: 'auto' | 'ethernet' | 'ip';
  writeup?: boolean;
};
const run = async (input: string | Uint8Array, o: Opts = {}): Promise<Output[]> =>
  tool.run(
    { bytes: typeof input === 'string' ? utf8Encode(input) : input },
    { fcs: o.fcs ?? 'auto', start: o.start ?? 'auto', writeup: o.writeup ?? false },
  );

const table = (out: Output[], label: string) => {
  const t = out.find((o) => o.type === 'table' && o.label === label);
  if (!t || t.type !== 'table') throw new Error(`no table ${label}`);
  return t.rows.map((r) => r.map(String));
};
const kv = (out: Output[], label: string) => {
  const t = out.find((o) => o.type === 'kv' && o.label === label);
  if (!t || t.type !== 'kv') throw new Error(`no kv ${label}`);
  return new Map(t.entries);
};
const text = (out: Output[], label: string) => {
  const t = out.find((o) => o.type === 'text' && o.label === label);
  if (!t || t.type !== 'text') throw new Error(`no text ${label}`);
  return t.value;
};
const CANDIDATE = 'Flag candidate: the masked bytes put back in order';
const MASKED = 'Masked bytes';
const CHECKS = 'Checksums, all recomputed (the stored value is never trusted)';
const DELTA = 'Checksum delta test';

describe('VLAN + IPv6 + ICMPv6 echo request / reply with masked bytes', () => {
  it('rebuilds every masked byte and assembles them in order', async () => {
    const out = await run(FX.vlan.text);
    const c = kv(out, CANDIDATE);
    expect(c.get('Masked bytes, in order (hex)')).toBe(FX.vlan.flag);
    expect(c.get('Status')).toBe('complete');
  });

  it('says how each byte was found, with an honest confidence', async () => {
    const rows = table(await run(FX.vlan.text), MASKED);
    const row = (frame: number, off: number) =>
      rows.find((r) => r[0] === `${frame}` && r[1] === `${off}`)!;
    expect(row(2, 12).slice(2, 5)).toEqual(['802.1Q · TPID', '0x81', 'certain']);
    expect(row(2, 24).slice(2, 5)).toEqual(['IPv6 · Next Header', '0x3a', 'certain']);
    expect(row(2, 58).slice(2, 5)).toEqual(['ICMPv6 · Type', '0x81', 'certain']);
    expect(row(2, 58)[5]).toContain('delta');
    expect(row(1, 28)[5]).toContain('swaps');
    // The Hop Limit is covered by no checksum but the FCS: found, but only probable.
    expect(row(1, 25).slice(2, 5)).toEqual(['IPv6 · Hop Limit', '0x40', 'probable']);
  });

  it('proves the reply Type with the checksum delta 0x0100', async () => {
    const out = await run(FX.vlan.text);
    const d = table(out, DELTA)[0]!;
    expect(d).toEqual([
      '1 → 2',
      `0x${FX.vlan.ckReq.toString(16)}`,
      `0x${FX.vlan.ckRep.toString(16)}`,
      '0x0100',
      '0x0100',
      'matches: reply Type = 129',
    ]);
    expect(table(out, 'Request / reply pairs')).toEqual([['1', '2', 'echo', 'yes']]);
  });

  it('checks the ICMPv6 checksum with the IPv6 pseudo-header and the FCS', async () => {
    const rows = table(await run(FX.vlan.text), CHECKS);
    expect(rows.map((r) => [r[0], r[1], r[4]!.split(' · ')[0]])).toEqual([
      ['1', 'ICMPv6 (IPv6 pseudo-header)', 'correct'],
      ['1', 'Ethernet FCS (CRC-32)', 'correct'],
      ['2', 'ICMPv6 (IPv6 pseudo-header)', 'correct'],
      ['2', 'Ethernet FCS (CRC-32)', 'correct'],
    ]);
  });

  it('warns that INGRESS / EGRESS is not request / reply', async () => {
    expect(resultToText(await run(FX.vlan.text))).toContain('INGRESS / EGRESS');
  });

  it('reads the same exchange from a pcap file', async () => {
    const pcap = new Uint8Array(
      readFileSync(new URL('../../../public/samples/frames-vlan-icmpv6.pcap', import.meta.url)),
    );
    const out = await run(pcap);
    expect(table(out, DELTA)[0]![3]).toBe('0x0100');
    expect(table(out, CHECKS).every((r) => r[4]!.startsWith('correct'))).toBe(true);
    expect(out.some((o) => o.type === 'kv' && o.label === CANDIDATE)).toBe(false);
  });

  it('writes a Markdown writeup with the method and the result', async () => {
    const md = text(await run(FX.vlan.text, { writeup: true }), 'Writeup (Markdown)');
    expect(md).toMatch(/^# Frame analysis/);
    for (const h of [
      '## Checksums',
      '## Delta test',
      '## Rebuilt bytes',
      '## How it was found',
      '## Result',
    ])
      expect(md).toContain(h);
    expect(md).toContain(FX.vlan.flag);
  });
});

describe('checksums are recomputed, never trusted', () => {
  it('flags an altered ICMPv4 checksum and gives the right one', async () => {
    const out = await run(FX.altered.text);
    const bad = table(out, CHECKS).find((r) => r[4] === 'ALTERED')!;
    expect(bad.slice(0, 4)).toEqual([
      '1',
      'ICMP',
      `0x${FX.altered.stored.toString(16).padStart(4, '0')}`,
      `0x${FX.altered.expected.toString(16).padStart(4, '0')}`,
    ]);
    expect(table(out, DELTA)[0]![5]).toContain('does not match');
    const summary = out.find((o) => o.type === 'note' && o.text.startsWith('Frames:'));
    expect(summary).toMatchObject({ level: 'warn' });
  });

  it('IPv4 + ICMP: the delta test proves a masked reply Type (8 → 0, Δ = 0xf7ff)', async () => {
    const out = await run(FX.delta4.text);
    expect(table(out, MASKED)[0]!.slice(2, 5)).toEqual(['ICMP · Type', '0x00', 'certain']);
    expect(table(out, DELTA)[0]!.slice(3)).toEqual(['0xf7ff', '0xf7ff', 'matches: reply Type = 0']);
  });

  it('TCP and UDP over IPv4 and IPv6 verify with their pseudo-headers', async () => {
    const rows = table(await run(FX.pseudo.text), CHECKS);
    expect(rows.map((r) => [r[1], r[4]])).toEqual([
      ['IPv4 header', 'correct'],
      ['TCP (IPv4 pseudo-header)', 'correct'],
      ['IPv4 header', 'correct'],
      ['UDP (IPv4 pseudo-header)', 'correct'],
      ['UDP (IPv6 pseudo-header)', 'correct'],
      ['TCP (IPv6 pseudo-header)', 'correct'],
    ]);
  });

  it('solves a masked UDP payload byte from the checksum (probable: nothing else covers it)', async () => {
    const out = await run(FX.pseudo.masked);
    const row = table(out, MASKED)[0]!;
    expect(row[3]).toBe(`0x${FX.pseudo.maskedValue.toString(16)}`);
    expect(row[4]).toBe('probable');
  });
});

describe('constraints', () => {
  it('6to4: the IPv4 address seen elsewhere completes 2002:c000:02??::, confirmed by the UDP checksum', async () => {
    const out = await run(FX.sixToFour.text);
    expect(table(out, MASKED)[0]!.slice(2, 5)).toEqual([
      'IPv6 · Source Address',
      '0x03',
      'certain',
    ]);
    expect(table(out, 'IPv6 addresses that carry an IPv4 address')[0]).toEqual([
      '2',
      '2002:c000:0203:0000:0000:0000:0000:0001',
      'IPv4 inside the address (6to4)',
      '192.0.2.3',
    ]);
  });

  it('QinQ: a masked outer TPID is 0x88a8, said to be probable', async () => {
    const rows = table(await run(FX.qinq.text), MASKED);
    expect(rows.map((r) => r.slice(2, 5))).toEqual([
      ['802.1ad/Q (outer) · TPID', '0x88', 'probable'],
      ['802.1ad/Q (outer) · TPID', '0xa8', 'probable'],
    ]);
  });

  it('field-by-field listing: the masked Next Header is the only one whose checksum is right', async () => {
    const out = await run(FX.fields);
    expect(table(out, MASKED)[0]!.slice(2, 5)).toEqual(['IPv6 · Next Header', '0x3a', 'certain']);
  });

  it('leaves unknown what nothing forces, and says the candidate is incomplete', async () => {
    // The Hop Limit of a frame without FCS is covered by no checksum.
    const req = FX.vlan.text.split('\n\n')[0]!.split(' ');
    const noFcs = req.slice(0, -4);
    noFcs[28] = 'c0';
    noFcs[29] = '00';
    const out = await run(noFcs.join(' '), { fcs: 'absent' });
    const c = kv(out, CANDIDATE);
    expect(c.get('Masked bytes, in order (hex)')).toBe('??');
    expect(c.get('Status')).toContain('incomplete');
    expect(table(out, MASKED)[0]!.slice(3, 5)).toEqual(['??', 'unknown']);
  });
});

describe('input', () => {
  it('malformed hex: a clear error, no crash', async () => {
    await expect(run('00 11 zz 33')).rejects.toThrow(ToolError);
    await expect(run('00 11 zz 33')).rejects.toThrow('Not hex: unexpected character "z"');
    await expect(run('00 11 2')).rejects.toThrow('Odd number of hex digits');
    await expect(run('   ')).rejects.toThrow(ToolError);
    await expect(run('Source: 999.1.1.1\nType: 0x80')).rejects.toThrow('is not a hex value');
  });

  it('never throws anything but a ToolError on truncated or odd frames', async () => {
    const full = FX.vlan.text.split('\n\n')[1]!.split(' ');
    for (let n = 1; n <= full.length; n += 3) {
      for (const masks of [[], [0], [n - 1], [12, 13, 24]]) {
        const bytes = full.slice(0, n).map((b, i) => (masks.includes(i) ? '??' : b));
        const out = await run(bytes.join(' ')).catch((e: unknown) => {
          if (!(e instanceof ToolError)) throw e;
          return [];
        });
        expect(Array.isArray(out)).toBe(true);
      }
    }
  });

  it('a tcpdump -X dump is not taken for a field listing', async () => {
    const dump =
      '0x0000:  4500 001c 0001 0000 4001 f9b5 0a00 0001  E.......@.......\n0x0010:  0a00 0002 0800 f7ff 0000 0000            ............';
    const rows = table(await run(dump), CHECKS);
    expect(rows[0]![1]).toBe('IPv4 header');
  });

  it('the packet decoder points masked bytes to this tool', async () => {
    expect(() => packetDecode.run('45 00 ?? 1c', { start: 'auto' })).toThrow('Frame analyzer');
  });

  it('detects masked frames on the home page, not plain hex', () => {
    const d = tool.detect!({ text: FX.vlan.text, bytes: utf8Encode(FX.vlan.text) });
    expect(d?.score).toBeGreaterThan(0.9);
    const plain = FX.altered.text;
    expect(tool.detect!({ text: plain, bytes: utf8Encode(plain) })).toBeNull();
  });
});

describe('FCS as a linear system', () => {
  it('recovers up to 4 unknown bytes from a known CRC-32', () => {
    const hex = FX.vlan.text
      .split('\n\n')[0]!
      .split(' ')
      .map((h) => (h === '??' ? '00' : h));
    const bytes = Uint8Array.from(hex, (h) => parseInt(h, 16));
    bytes[25] = 0x40;
    bytes[28] = 0xc0;
    bytes[29] = 0x00;
    const f: Frame = {
      no: 1,
      bytes,
      known: new Uint8Array(bytes.length).fill(1),
      masked: new Uint8Array(bytes.length),
      link: 'ethernet',
    };
    expect(fcsValid(f)).toBe(true);
    const holes = [20, 33, 47, 70];
    const want = holes.map((p) => bytes[p]!);
    for (const p of holes) f.known[p] = 0;
    expect(solveFcs(f, holes)).toEqual(want);
    expect(solveFcs(f, [1, 2, 3, 4, 5])).toBeNull();
  });
});
