import { describe, expect, it } from 'vitest';
import type { FileInput, Output } from '../../core/types';
import { TLS13_FLAG, TLS13_KEYLOG, tls13Pcap } from './_tls-fixtures-tls13';
import tool from './tls-decrypt';

const file = (bytes: Uint8Array): FileInput => ({ bytes, name: 'k' }) as FileInput;
async function go(key: FileInput | null): Promise<Output[]> {
  const r = await tool.run(
    { bytes: tls13Pcap(), name: 'x.pcap' } as never,
    { key, budget: 1 } as never,
  );
  return r as Output[];
}

describe('tls-decrypt tool, TLS 1.3', () => {
  it('decrypts with a keylog', async () => {
    const o = await go(file(new TextEncoder().encode(TLS13_KEYLOG)));
    const d = JSON.stringify(o);
    expect(d).toContain(TLS13_FLAG);
    expect(d).toContain('TLS 1.3');
    expect(o[0]).toMatchObject({ type: 'note', level: 'success' });
  });

  it('asks for a keylog when none is given', async () => {
    const o = await go(null);
    expect(o.some((x) => x.type === 'note' && x.level === 'warn' && /keylog/i.test(x.text))).toBe(
      true,
    );
    expect(JSON.stringify(o)).not.toContain(TLS13_FLAG);
  });
});
