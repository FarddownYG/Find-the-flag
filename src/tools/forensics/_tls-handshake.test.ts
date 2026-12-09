import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lookupCipherSuite, parseTls, parseTlsRecords } from './_tls-handshake';

// ---- reference serializer (wire format only, independent from the parser) ----
const cat = (...p: number[][]): number[] => p.flat();
const be = (v: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => (v >> (8 * (n - 1 - i))) & 0xff);
const rec = (type: number, ver: number, body: number[]): number[] =>
  cat([type], be(ver, 2), be(body.length, 2), body);
const hsMsg = (type: number, body: number[]): number[] => cat([type], be(body.length, 3), body);
const range = (start: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => (start + i) & 0xff);

const CRAND = range(0x10, 32);
const SRAND = range(0xa0, 32);
const SNI = 'flag.ctf';

function clientHelloBody(): number[] {
  const host = [...SNI].map((ch) => ch.charCodeAt(0));
  const sniExt = cat(
    be(0, 2),
    be(host.length + 5, 2),
    be(host.length + 3, 2),
    [0],
    be(host.length, 2),
    host,
  );
  const suites = cat(be(0x0035, 2), be(0x002f, 2));
  return cat(
    be(0x0301, 2),
    CRAND,
    [0],
    be(suites.length, 2),
    suites,
    [1, 0],
    be(sniExt.length, 2),
    sniExt,
  );
}
const serverHelloBody = (): number[] => cat(be(0x0301, 2), SRAND, [0], be(0x002f, 2), [0]);
const certBody = (der: number[]): number[] => cat(be(der.length + 3, 3), be(der.length, 3), der);

let dir: string;
let der: number[];
let pem: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ftf-tls-'));
  const key = join(dir, 'k.pem');
  const crt = join(dir, 'c.pem');
  const crtDer = join(dir, 'c.der');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:512',
      '-nodes',
      '-keyout',
      key,
      '-out',
      crt,
      '-subj',
      '/CN=flag.ctf',
      '-days',
      '30',
    ],
    { stdio: 'ignore' },
  );
  execFileSync('openssl', ['x509', '-in', crt, '-outform', 'DER', '-out', crtDer], {
    stdio: 'ignore',
  });
  der = [...readFileSync(crtDer)];
  pem = readFileSync(crt, 'utf8');
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const PMS = range(1, 64);
function session(splitServerHello = false): { c2s: Uint8Array; s2c: Uint8Array } {
  const c2s = cat(
    rec(22, 0x0301, hsMsg(1, clientHelloBody())),
    rec(22, 0x0301, hsMsg(16, cat(be(64, 2), PMS))),
    rec(20, 0x0301, [1]),
    rec(22, 0x0301, range(0, 40)),
    rec(23, 0x0301, range(0, 32)),
  );
  const sh = hsMsg(2, serverHelloBody());
  const rest = cat(hsMsg(11, certBody(der)), hsMsg(14, []));
  const s2c = splitServerHello
    ? cat(rec(22, 0x0301, sh.slice(0, 20)), rec(22, 0x0301, cat(sh.slice(20), rest)))
    : cat(rec(22, 0x0301, cat(sh, rest)));
  return {
    c2s: Uint8Array.from(c2s),
    s2c: Uint8Array.from(
      cat(s2c, rec(20, 0x0301, [1]), rec(23, 0x0301, range(0, 48)), rec(23, 0x0301, range(5, 16))),
    ),
  };
}

describe('parseTls', () => {
  it('extracts the RSA-kx handshake material', () => {
    const { c2s, s2c } = session();
    const r = parseTls(c2s, s2c);
    const h = r.handshake;
    expect([...(h.clientRandom ?? [])]).toEqual(CRAND);
    expect([...(h.serverRandom ?? [])]).toEqual(SRAND);
    expect(h.version).toBe(0x0301);
    expect(h.clientVersion).toBe(0x0301);
    expect(h.cipherSuite?.name).toBe('TLS_RSA_WITH_AES_128_CBC_SHA');
    expect(h.cipherSuite?.kx).toBe('RSA');
    expect(h.sni).toBe(SNI);
    expect(h.certificatesDer).toHaveLength(1);
    const jwk = new X509Certificate(pem).publicKey.export({ format: 'jwk' });
    const n = BigInt(`0x${Buffer.from(jwk.n ?? '', 'base64url').toString('hex')}`);
    expect(r.warnings).toEqual([]);
    expect(h.serverCert?.rsa?.n).toBe(n);
    expect(h.encryptedPreMaster?.length).toBe(64);
    expect([...(h.encryptedPreMaster ?? [])]).toEqual(PMS);
    expect(h.hasServerKeyExchange).toBe(false);
    expect(h.isSsl2ClientHello).toBe(false);
    expect(r.warnings).toEqual([]);
    expect(r.appData.filter((a) => a.dir === 0)).toHaveLength(1);
    expect(r.appData.filter((a) => a.dir === 1)).toHaveLength(2);
    expect(r.records.map((x) => `${x.dir}:${x.seq}`)).toEqual([
      '0:0',
      '0:1',
      '0:2',
      '0:3',
      '0:4',
      '1:0',
      '1:1',
      '1:2',
      '1:3',
    ]);
    expect(parseTlsRecords(c2s, s2c)).toHaveLength(9);
  });

  it('reassembles a ServerHello split over two records', () => {
    const { c2s, s2c } = session(true);
    const h = parseTls(c2s, s2c).handshake;
    expect([...(h.serverRandom ?? [])]).toEqual(SRAND);
    expect(h.cipherSuite?.id).toBe(0x002f);
    expect(h.serverCert?.rsa).not.toBeNull();
  });

  it('warns on a truncated record without crashing', () => {
    const { c2s, s2c } = session();
    const r = parseTls(c2s, s2c.subarray(0, s2c.length - 7));
    expect(r.warnings.some((w) => w.includes('truncated'))).toBe(true);
    expect(r.handshake.cipherSuite?.id).toBe(0x002f);
    expect(() => parseTls(new Uint8Array([22, 3]), new Uint8Array(0))).not.toThrow();
  });

  it('parses an SSLv2 ClientHello with the challenge right-aligned', () => {
    const challenge = range(0x40, 16);
    const specs = [0x01, 0x00, 0x80];
    const body = cat(
      [1],
      be(0x0301, 2),
      be(specs.length, 2),
      be(0, 2),
      be(16, 2),
      specs,
      challenge,
    );
    const c2s = Uint8Array.from(cat(be(0x8000 | body.length, 2), body, rec(23, 0x0301, [9, 9])));
    const r = parseTls(c2s, new Uint8Array(0));
    expect(r.handshake.isSsl2ClientHello).toBe(true);
    expect(r.handshake.clientVersion).toBe(0x0301);
    expect([...(r.handshake.clientRandom ?? [])]).toEqual([
      ...new Array<number>(16).fill(0),
      ...challenge,
    ]);
    expect(r.appData).toHaveLength(1);
  });
});

describe('lookupCipherSuite', () => {
  it('describes ECDHE GCM suites', () => {
    const s = lookupCipherSuite(0xc02f);
    expect(s?.kx).toBe('ECDHE');
    expect(s?.aead).toBe(true);
    expect(s?.fixedIvLen).toBe(4);
  });
  it('knows 3DES and RC4 and rejects unknown ids', () => {
    expect(lookupCipherSuite(0x000a)).toMatchObject({ keyLen: 24, blockLen: 8, macKeyLen: 20 });
    expect(lookupCipherSuite(0x0004)).toMatchObject({ macKeyLen: 16, mac: 'MD5', blockLen: 0 });
    expect(lookupCipherSuite(0x009d)).toMatchObject({ prfHash: 'sha384', keyLen: 32 });
    expect(lookupCipherSuite(0xffff)).toBeNull();
  });
});
