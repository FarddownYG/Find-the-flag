import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bytesToLong } from '../crypto/_bigint';
import { parseDer } from './_asn1';
import { parsePem } from './_pem';
import { parseCertificate } from './_x509';

let dir = '';
let rsaPem = '';
let ecPem = '';
const firstPem = (s: string) => {
  const b = parsePem(s)[0];
  if (!b) throw new Error('no PEM block');
  return b;
};
const b64u = (s: string) => bytesToLong(Uint8Array.from(Buffer.from(s, 'base64url')));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ftf-x509-'));
  const run = (args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
  run([
    'req',
    '-x509',
    '-newkey',
    'rsa:512',
    '-nodes',
    '-keyout',
    join(dir, 'k.pem'),
    '-out',
    join(dir, 'c.pem'),
    '-days',
    '30',
    '-subj',
    '/C=FR/O=Find The Flag/CN=ftf.test',
  ]);
  rsaPem = readFileSync(join(dir, 'c.pem'), 'utf8');
  run([
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    join(dir, 'ek.pem'),
    '-out',
    join(dir, 'ec.pem'),
    '-days',
    '30',
    '-subj',
    '/CN=ec.ftf.test',
  ]);
  ecPem = readFileSync(join(dir, 'ec.pem'), 'utf8');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('X.509 parser vs Node/OpenSSL', () => {
  it('matches subject, validity and RSA key', () => {
    const ref = new X509Certificate(rsaPem);
    const c = parseCertificate(firstPem(rsaPem).der);
    expect(c.subject).toBe(ref.subject.split('\n').join(', '));
    expect(c.subject).toContain('CN=ftf.test');
    expect(c.issuer).toBe(c.subject);
    const jwk = ref.publicKey.export({ format: 'jwk' });
    expect(c.rsa).not.toBeNull();
    expect(c.rsa?.n).toBe(b64u(jwk.n ?? ''));
    expect(c.rsa?.e).toBe(b64u(jwk.e ?? ''));
    expect(c.rsa?.bits).toBe(512);
    expect(c.pubKeyAlgOid).toBe('1.2.840.113549.1.1.1');
    expect(c.sigAlgOid).toBe('1.2.840.113549.1.1.11');
    expect(c.notBefore.getTime()).toBeLessThan(c.notAfter.getTime());
    expect(c.notBefore.getTime()).toBe(new Date(ref.validFrom).getTime());
    expect(c.notAfter.getTime()).toBe(new Date(ref.validTo).getTime());
    expect(c.serial).toBe(BigInt('0x' + ref.serialNumber));
  });

  it('exposes the SPKI DER as a SEQUENCE', () => {
    const c = parseCertificate(firstPem(rsaPem).der);
    const spki = parseDer(c.spkiDer);
    expect(spki.tag).toBe(0x10);
    expect(spki.end).toBe(c.spkiDer.length);
    const ref = new X509Certificate(rsaPem).publicKey.export({ format: 'der', type: 'spki' });
    expect(Buffer.from(c.spkiDer).equals(ref)).toBe(true);
  });

  it('fills everything but rsa for an EC certificate', () => {
    const c = parseCertificate(firstPem(ecPem).der);
    expect(c.rsa).toBeNull();
    expect(c.pubKeyAlgOid).toBe('1.2.840.10045.2.1');
    expect(c.subject).toBe('CN=ec.ftf.test');
    expect(c.spkiDer.length).toBeGreaterThan(60);
  });

  it('rejects garbage', () => {
    expect(() => parseCertificate(Uint8Array.from([0x30, 0x03, 0x02, 0x01, 0x01]))).toThrow();
  });
});
