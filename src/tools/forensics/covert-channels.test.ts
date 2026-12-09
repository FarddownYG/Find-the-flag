import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { utf8Encode } from '../../lib/bytes';
import { hunt, type Series } from './_covert';
import tool from './covert-channels';

// covert-headers.pcap comes from scripts/gen-samples-covert.mjs (its own frame builder).

const sample = () =>
  new Uint8Array(
    readFileSync(new URL('../../../public/samples/covert-headers.pcap', import.meta.url)),
  );
const run = async (bytes: Uint8Array, flag = ''): Promise<Output[]> =>
  tool.run({ bytes }, { flag });
const notes = (out: Output[]) => out.flatMap((o) => (o.type === 'note' ? [o.text] : []));
const rows = (out: Output[], label: string) => {
  const t = out.find((o) => o.type === 'table' && o.label === label);
  if (!t || t.type !== 'table') throw new Error(`no ${label}`);
  return t.rows.map((r) => r.map(String));
};

describe('covert channels', () => {
  it('finds the three hidden flags: IP ID low byte, TTL bits, timing bits', async () => {
    const n = notes(await run(sample()));
    expect(n).toContain(
      'Flag ftf{ip_id_covert} in IPv4 Identification (10.0.0.5 → 10.0.0.9 ICMP), read as low byte.',
    );
    expect(n).toContain(
      'Flag ftf{ttl_bits} in IPv4 TTL (10.0.0.6 → 10.0.0.9 UDP), read as bits (65 = 1).',
    );
    expect(n.some((x) => x.startsWith('Flag ftf{t1m1ng} in Time since previous packet'))).toBe(
      true,
    );
  });

  it('lists every series tested, ordinary traffic as counters, and the port-knock sequence', async () => {
    const out = await run(sample());
    const tested = rows(out, 'Every series tested');
    const noise = tested.filter((r) => r[0] === '10.0.0.2 → 93.184.216.34 TCP');
    expect(noise.find((r) => r[1] === 'IPv4 Identification')![3]).toBe(
      'regular counter: normal behaviour',
    );
    expect(noise.find((r) => r[1] === 'TCP Sequence Number')![3]).toBe(
      'regular counter: normal behaviour',
    );
    expect(noise.some((r) => r[3] === 'readable text found')).toBe(false);
    expect(rows(out, 'Destination ports in order (port knocking?)')).toEqual([
      ['10.0.0.8 → 10.0.0.9 TCP', '7000, 8000, 9000, 22'],
    ]);
  });

  it('a flag-looking match made of binary noise is not reported', () => {
    const s: Series = {
      flow: 'a → b UDP',
      field: 'X',
      bits: 8,
      values: [0x61, 0x7b, 0x01, 0x02, 0x7d],
    };
    expect(hunt([s]).candidates.filter((c) => c.flag)).toEqual([]);
  });

  it('garbage input: a clear error', async () => {
    await expect(run(utf8Encode('hello'))).rejects.toThrow(ToolError);
  });
});
