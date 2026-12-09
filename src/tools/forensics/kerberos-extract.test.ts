import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import tool from './kerberos-extract';
import { asReq, buildKerberosPcap } from './_krb5-fixtures';
import { buildPaTsEnc, defaultSalt, encryptKrb5pa, initPrimitives } from './_krb5-crypt';

const NO_CRACK = { crack: false, wordlist: null };

const run = async (bytes: Uint8Array, opts: { crack: boolean; wordlist: null } = NO_CRACK) =>
  resultToText(await tool.run({ bytes, name: 'c.pcap' }, opts));

describe('kerberos-extract tool', () => {
  it('rejects input that is not a capture', async () => {
    await expect(
      tool.run({ bytes: Uint8Array.of(1, 2, 3, 4), name: 'x' }, NO_CRACK),
    ).rejects.toThrow();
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
    const pcap = buildKerberosPcap([
      { der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18 }), toServer: true },
    ]);
    const text = await run(pcap);
    expect(text).toContain('Packets on port 88');
    expect(text).toMatch(/pre-auth/i);
  });

  it('cracks a weak AS-REQ password in the browser and proves it with the timestamp', async () => {
    const prims = await initPrimitives();
    const t = 1700000123;
    const cipher = await encryptKrb5pa(
      prims,
      18,
      'Welcome1!',
      defaultSalt('EXAMPLE.COM', 'victim'),
      buildPaTsEnc(t),
      new Uint8Array(16).fill(4),
    );
    const pcap = buildKerberosPcap([
      {
        der: asReq({ user: 'victim', realm: 'EXAMPLE.COM', etype: 18, cipher, till: t }),
        toServer: true,
        time: t,
      },
    ]);
    const text = await run(pcap, { crack: true, wordlist: null });
    expect(text).toContain('Welcome1!');
    expect(text).toContain('2023-11-14T22:15:23Z'); // the decrypted timestamp == the frame time
  });
});
