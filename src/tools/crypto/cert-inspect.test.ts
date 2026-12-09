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
