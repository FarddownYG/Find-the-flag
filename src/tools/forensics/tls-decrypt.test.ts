import { describe, expect, it } from 'vitest';
import type { FileInput, Output } from '../../core/types';
import {
  TLS_RSA512_CLIENT_RANDOM_HEX,
  TLS_RSA512_FLAG,
  TLS_RSA512_MASTER_SECRET_HEX,
  tlsRsa512KeyDer,
  tlsRsa512Pcap,
} from './_tls-fixtures';
import { TLS_LIB_FLAG, TLS_WEAK_FLAG, tlsLibPcap, tlsWeakPcap } from './_tls-fixtures-extra';
import tool from './tls-decrypt';

const file = (bytes: Uint8Array): FileInput => ({ bytes, name: 'k' }) as FileInput;

async function go(bytes: Uint8Array, key: FileInput | null = null, budget = 3): Promise<Output[]> {
  const r = await tool.run({ bytes, name: 'x.pcap' } as never, { key, budget } as never);
  return r as Output[];
}
const dump = (o: Output[]) => JSON.stringify(o);

describe('tls-decrypt tool', () => {
  it('decrypts with a library key', async () => {
    const o = await go(tlsLibPcap());
    expect(dump(o)).toContain(TLS_LIB_FLAG);
    expect(o[0]).toMatchObject({ type: 'note', level: 'success' });
    expect(dump(o).toLowerCase()).toContain('librar');
  });

  it('cracks a weak key', async () => {
    const o = await go(tlsWeakPcap(), null, 5);
    expect(dump(o)).toContain(TLS_WEAK_FLAG);
    expect(dump(o).toLowerCase()).toMatch(/fermat|cracked/);
  });

  it('uses a provided key', async () => {
    const o = await go(tlsRsa512Pcap(), file(tlsRsa512KeyDer()));
    expect(dump(o)).toContain(TLS_RSA512_FLAG);
  });

  it('uses a keylog', async () => {
    const log = new TextEncoder().encode(
      `CLIENT_RANDOM ${TLS_RSA512_CLIENT_RANDOM_HEX} ${TLS_RSA512_MASTER_SECRET_HEX}\n`,
    );
    const o = await go(tlsRsa512Pcap(), file(log));
    expect(dump(o)).toContain(TLS_RSA512_FLAG);
  });

  it('explains when the key is not found', async () => {
    const o = await go(tlsRsa512Pcap(), null, 0);
    const d = dump(o);
    expect(d).not.toContain(TLS_RSA512_FLAG);
    expect(d).toContain('factordb.com/api?query=');
    expect(o.some((x) => x.type === 'text' && /^\d{100,}$/.test(x.value))).toBe(true);
    expect(d).toContain('- ');
  });
});
