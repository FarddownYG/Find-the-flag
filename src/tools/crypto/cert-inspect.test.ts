import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import { resultToText } from '../../core/result-text';
import type { Output } from '../../core/types';
import tool from './cert-inspect';

const run = (input: string, crack = 2): Promise<Output[]> =>
  Promise.resolve(tool.run(input, { crack }));

interface Fixture {
  pem: string;
  subject: string;
  n: bigint;
}

let dir = '';
const fixtures: Record<number, Fixture> = {};

function makeCert(bits: number, cn: string): Fixture {
  const key = join(dir, `k${bits}.pem`);
  const crt = join(dir, `c${bits}.pem`);
  execFileSync('openssl', ['genrsa', '-out', key, String(bits)], { stdio: 'ignore' });
  execFileSync(
    'openssl',
    ['req', '-x509', '-new', '-key', key, '-subj', `/CN=${cn}`, '-days', '30', '-out', crt],
    { stdio: 'ignore' },
  );
  const pem = readFileSync(crt, 'utf8');
  const x = new X509Certificate(pem);
  const jwk = x.publicKey.export({ format: 'jwk' });
  const n = BigInt('0x' + Buffer.from(jwk.n ?? '', 'base64url').toString('hex'));
  return { pem, subject: `CN=${cn}`, n };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ftf-cert-'));
  fixtures[512] = makeCert(512, 'weak512.example');
  fixtures[2048] = makeCert(2048, 'strong2048.example');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('cert-inspect', () => {
  it.each([512, 2048])('reads a %i-bit certificate like Node does', async (bits) => {
    const f = fixtures[bits]!;
    const out = await run(f.pem);
    const text = resultToText(out);
    expect(text).toContain(f.subject);
    expect(text).toContain(f.n.toString(10));
    expect(text).toContain(String(bits));
    const notes = out.filter((o) => o.type === 'note');
    if (bits === 512)
      expect(notes.some((n) => n.level === 'warn' || n.level === 'error')).toBe(true);
    else expect(notes.some((n) => n.level === 'error')).toBe(false);
  });

  it('parses bare base64 DER', async () => {
    const f = fixtures[2048]!;
    const b64 = f.pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
    expect(resultToText(await run(b64))).toContain(f.n.toString(10));
  });

  it('rejects input with no certificate', async () => {
    await expect(run('hello world')).rejects.toBeInstanceOf(ToolError);
  });
});

describe('a full-size key with close primes', () => {
  // 2048-bit certificate made with Python (cryptography): q is the next prime after p + 480 random bits.
  const CLOSE = `-----BEGIN CERTIFICATE-----
MIICqzCCAZOgAwIBAgIBBzANBgkqhkiG9w0BAQsFADAYMRYwFAYDVQQDDA1jbG9z
ZS5leGFtcGxlMCAXDTIwMDEwMTAwMDAwMFoYDzIwNTAwMTAxMDAwMDAwWjAYMRYw
FAYDVQQDDA1jbG9zZS5leGFtcGxlMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIB
CgKCAQEA/6hONwPyuk940CRLX7f2dCGQ4jUFDYYrU10fnsr3yQa97gyabZAK3pns
hKWUXwjskjzopLrLf1cr3XMK8jHmOqT+niBE7G4p6n7/51H965M/Am/1qWkvc8i9
dfeML5tzWHqw1kxFsv9u9DpTkLQuRGYVy3RK4dO8YIDyJQbk0QUUMLgP07CJeglD
7M8loRH3uYpfCruxDV9YGASjiWKIODAHlpI/IebRayJwdWxoDIrh55+vuNI0L70l
ms7iMrzOL+O1V7tHvzVyLSy/C4Mw+KQFFTHBlePgo2Dh9Yp1NGuxM6Or1fDZouxa
fqFGAMoeUOPn9n4FpsT1JuSefMIloQIDAQABMA0GCSqGSIb3DQEBCwUAA4IBAQAd
UrojQRXaaq4SbTeNgQv9sg62QgdGRu97PcHbsk8p6UopPeBFcJSG3TrYqKjC0Gp0
nmmOXIoHFNy1F3j8RJ+wt1tga/9mWzqghelXhON/aqbHUI8wqLUcEnwaqM9kvR1Z
gqlw2i+AWmqmV9SIAZm5uDWg/cr0rt62Gjdewzt/hzjHl4y4tsFDH/rhVVHn7EJU
1WQaywn1cvkfAFSeTiSHqe8hFW/wLrEER7RR93MnKbUl8oXLtk/8GTEKAby5l0Ow
X8HTLljBptXWW8R+JVIjg2yfL0dQpGenM9+WqSiUPIIik8eIztRjb0UZ+Jex5IdP
O2GGXSlEH+iYU4HTX1pL
-----END CERTIFICATE-----
`;

  it('is factored, not reported as adequate and "not factored"', async () => {
    const out = await run(CLOSE);
    expect(resultToText(out)).toContain(
      'p=179648997533920057383578648064273239350263905990499765159782570971895668918647244834107757570716857352351901133462105209919441811655497297174678594585782290969943318735032395520298342844256479737090427738156800745648836186537809175069751610567099870252051036930005969269874471792287030672428520397858776972687',
    );
    expect(out[0]).toMatchObject({ type: 'note', level: 'error' });
  });
});
