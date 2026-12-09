import { describe, expect, it } from 'vitest';
import { analyze } from './_pcap-analyze';
import { asRep, asReq, buildKerberosPcap, tgsRep } from './_krb5-fixtures';
import { extractKerberos } from './_krb5';

const cipher18 = new Uint8Array(52).map((_, i) => (i * 7 + 3) & 0xff);
const cipher23 = new Uint8Array(60).map((_, i) => (i * 5 + 9) & 0xff);

describe('Kerberos extraction from a capture', () => {
  const pcap = buildKerberosPcap([
    // First AS-REQ: no pre-auth — must be ignored.
    { der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18 }), toServer: true },
    // Second AS-REQ: AES256 pre-auth timestamp — krb5pa mode 19900.
    {
      der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18, cipher: cipher18 }),
      toServer: true,
    },
    // Another with RC4 — krb5pa mode 7500.
    {
      der: asReq({ user: 'bob', realm: 'EXAMPLE.COM', etype: 23, cipher: cipher23 }),
      toServer: true,
    },
    // AS-REP enc-part (AES256) — krb5asrep mode 32200.
    {
      der: asRep({ user: 'carol', realm: 'EXAMPLE.COM', etype: 18, cipher: cipher18 }),
      toServer: false,
    },
    // TGS-REP ticket (RC4) — krb5tgs mode 13100.
    {
      der: tgsRep({
        user: 'dave',
        realm: 'EXAMPLE.COM',
        etype: 23,
        cipher: cipher23,
        spn: ['HTTP', 'web.example.com'],
      }),
      toServer: false,
    },
  ]);

  const found = extractKerberos(analyze(pcap).pkts);

  it('ignores the pre-auth-less AS-REQ and finds every crackable message', () => {
    const kinds = found.map((f) => `${f.kind}/${f.mode}`).sort();
    expect(kinds).toEqual(['krb5asrep/32200', 'krb5pa/19900', 'krb5pa/7500', 'krb5tgs/13100']);
  });

  it('builds the krb5pa AES string with no checksum split and the user/realm', () => {
    const pa = found.find((f) => f.mode === 19900)!;
    expect(pa.hash).toMatch(/^\$krb5pa\$18\$alice\$EXAMPLE\.COM\$[0-9a-f]+$/);
    expect(pa.user).toBe('alice');
    expect(pa.etype).toBe(18);
  });

  it('keeps hashcat’s empty salt field for RC4 krb5pa (mode 7500)', () => {
    const pa = found.find((f) => f.mode === 7500)!;
    expect(pa.hash).toMatch(/^\$krb5pa\$23\$bob\$EXAMPLE\.COM\$\$[0-9a-f]+$/);
  });

  it('splits the RC4 TGS checksum (first 16 bytes) and wraps user/realm/spn', () => {
    const tgs = found.find((f) => f.mode === 13100)!;
    expect(tgs.hash).toMatch(
      /^\$krb5tgs\$23\$\*dave\$EXAMPLE\.COM\$HTTP\/web\.example\.com\*\$[0-9a-f]{32}\$[0-9a-f]+$/,
    );
    expect(tgs.spn).toBe('HTTP/web.example.com');
  });

  it('joins AS-REP roast as user@realm:checksum for RC4, user/realm for AES', () => {
    const asrep = found.find((f) => f.mode === 32200)!;
    expect(asrep.hash).toMatch(/^\$krb5asrep\$18\$carol\$EXAMPLE\.COM\$[0-9a-f]{24}\$[0-9a-f]+$/);
  });
});
