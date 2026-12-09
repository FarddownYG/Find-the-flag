import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import tool from './kerberos-extract';
import { asReq, buildKerberosPcap } from './_krb5-fixtures';

const run = async (bytes: Uint8Array) =>
  resultToText(await tool.run({ bytes, name: 'c.pcap' }, {}));

describe('kerberos-extract tool', () => {
  it('rejects input that is not a capture', () => {
    expect(() => tool.run({ bytes: Uint8Array.of(1, 2, 3, 4), name: 'x' }, {})).toThrow();
  });

  it('extracts a krb5pa AES256 hash and exports the hashcat command', async () => {
    const pcap = buildKerberosPcap([
      {
        der: asReq({
          user: 'alice',
          realm: 'EXAMPLE.COM',
          etype: 18,
          cipher: new Uint8Array(52).fill(7),
        }),
        toServer: true,
      },
    ]);
    const text = await run(pcap);
    expect(text).toContain('$krb5pa$18$alice$EXAMPLE.COM$');
    expect(text).toContain('hashcat -m 19900');
    expect(text).toContain('john --format=krb5pa-sha1');
  });

  it('explains what it inspected when nothing is crackable (no bare "nothing")', async () => {
    // A capture with only a pre-auth-less AS-REQ: nothing to crack, but it must say why.
    const pcap = buildKerberosPcap([
      { der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18 }), toServer: true },
    ]);
    const text = await run(pcap);
    expect(text).toContain('Packets on port 88');
    expect(text).toMatch(/pre-auth/i);
  });
});
