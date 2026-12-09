import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bytesToLong } from '../crypto/_bigint';
import {
  loadRsaPrivateKey,
  parsePem,
  parsePkcs1PrivateKey,
  parsePkcs8PrivateKey,
  parseRsaPublicKeyDer,
} from './_pem';

let dir = '';
let pkcs1 = '';
let pkcs8 = '';
const firstPem = (s: string) => {
  const b = parsePem(s)[0];
  if (!b) throw new Error('no PEM block');
  return b;
};
const b64u = (s: string | undefined) =>
  bytesToLong(Uint8Array.from(Buffer.from(s ?? '', 'base64url')));

function expected(pem: string) {
  const j = createPrivateKey(pem).export({ format: 'jwk' });
  return {
    n: b64u(j.n),
    e: b64u(j.e),
    d: b64u(j.d),
    p: b64u(j.p),
    q: b64u(j.q),
    dp: b64u(j.dp),
    dq: b64u(j.dq),
    qinv: b64u(j.qi),
    bits: 512,
  };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ftf-pem-'));
  const run = (args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
  run(['genrsa', '-traditional', '-out', join(dir, 'k1.pem'), '512']);
  run(['pkcs8', '-topk8', '-nocrypt', '-in', join(dir, 'k1.pem'), '-out', join(dir, 'k8.pem')]);
  pkcs1 = readFileSync(join(dir, 'k1.pem'), 'utf8');
  pkcs8 = readFileSync(join(dir, 'k8.pem'), 'utf8');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('PEM + RSA keys vs Node/OpenSSL', () => {
  it('labels the blocks', () => {
    expect(firstPem(pkcs1).label).toBe('RSA PRIVATE KEY');
    expect(firstPem(pkcs8).label).toBe('PRIVATE KEY');
    expect(parsePem(pkcs1 + pkcs8)).toHaveLength(2);
    expect(parsePem('nothing here')).toEqual([]);
  });

  it('parses PKCS#1 exactly', () => {
    expect(parsePkcs1PrivateKey(firstPem(pkcs1).der)).toEqual(expected(pkcs1));
  });

  it('parses PKCS#8 exactly', () => {
    expect(parsePkcs8PrivateKey(firstPem(pkcs8).der)).toEqual(expected(pkcs8));
  });

  it('loads from string, PEM bytes and raw DER', () => {
    const want = expected(pkcs1);
    expect(loadRsaPrivateKey(pkcs1)).toEqual(want);
    expect(loadRsaPrivateKey(pkcs8)).toEqual(want);
    expect(loadRsaPrivateKey(new TextEncoder().encode(pkcs8))).toEqual(want);
    expect(loadRsaPrivateKey(firstPem(pkcs1).der)).toEqual(want);
    expect(loadRsaPrivateKey(firstPem(pkcs8).der)).toEqual(want);
  });

  it('parses public keys in SPKI and PKCS#1 forms', () => {
    const pub = createPublicKey(pkcs1);
    const j = pub.export({ format: 'jwk' });
    const want = { n: b64u(j.n), e: b64u(j.e), bits: 512 };
    expect(parseRsaPublicKeyDer(pub.export({ format: 'der', type: 'spki' }))).toEqual(want);
    expect(parseRsaPublicKeyDer(pub.export({ format: 'der', type: 'pkcs1' }))).toEqual(want);
  });

  it('refuses non-RSA input with a clear error', () => {
    expect(() =>
      loadRsaPrivateKey('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'),
    ).toThrow(/No RSA private key/);
    expect(() => loadRsaPrivateKey(Uint8Array.from([1, 2, 3]))).toThrow(/No RSA private key/);
    const ec = execFileSync(
      'openssl',
      ['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:prime256v1'],
      { encoding: 'utf8' },
    );
    expect(() => loadRsaPrivateKey(ec)).toThrow(/not an RSA key/);
  });
});
