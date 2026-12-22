import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { modPow } from '../crypto/_bigint';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { decryptTlsSession } from './_tls-decrypt';
import { findRsaKey, reconstructFromPQ } from './_tls-key-finder';
import { parseTls } from './_tls-handshake';
import { TLS_RSA512_FLAG, tlsRsa512KeyDer, tlsRsa512Pcap } from './_tls-fixtures';
import {
  TLS_LIB_FLAG,
  TLS_WEAK_FLAG,
  TLS_WEAK_N_DEC,
  TLS_WEAK_P_DEC,
  TLS_WEAK_Q_DEC,
  tlsLibPcap,
  tlsWeakPcap,
} from './_tls-fixtures-extra';

function parsePcap(pcap: Uint8Array) {
  const cap = readCapture(pcap);
  const f = new FragmentTable();
  const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
  const s = streams[0]!;
  return parseTls(s.c2s, s.s2c);
}

function certOf(pcap: Uint8Array) {
  const parse = parsePcap(pcap);
  const rsa = parse.handshake.serverCert?.rsa;
  if (!rsa) throw new Error('certificat RSA absent');
  return { parse, cert: rsa };
}

const text = (b: Uint8Array | undefined): string => new TextDecoder().decode(b);

describe('findRsaKey', () => {
  it('bibliothèque : retrouve la clé par modulus et déchiffre', async () => {
    const { parse, cert } = certOf(tlsLibPcap());
    const res = await findRsaKey(cert);
    expect(res.source).toBe('library');
    expect(res.modulusVerified).toBe(true);
    expect(res.key!.n).toBe(cert.n);
    const dec = await decryptTlsSession(parse, res.key!);
    expect(text(dec.s2cPlain)).toContain(TLS_LIB_FLAG);
  });

  it('cassage : Fermat factorise la clé faible', async () => {
    const { parse, cert } = certOf(tlsWeakPcap());
    const res = await findRsaKey(cert, { budgetMs: 5000 });
    expect(res.source).toBe('cracked');
    expect(res.weakness).toContain('Fermat');
    expect(res.modulusVerified).toBe(true);
    const got = [res.key!.p!, res.key!.q!].sort((a, b) => (a < b ? -1 : 1));
    const want = [BigInt(TLS_WEAK_P_DEC), BigInt(TLS_WEAK_Q_DEC)].sort((a, b) => (a < b ? -1 : 1));
    expect(got).toEqual(want);
    expect(res.key!.p! * res.key!.q!).toBe(cert.n);
    const dec = await decryptTlsSession(parse, res.key!);
    expect(text(dec.s2cPlain)).toContain(TLS_WEAK_FLAG);
  });

  it('clé fournie valide : acceptée', async () => {
    const { parse, cert } = certOf(tlsRsa512Pcap());
    const res = await findRsaKey(cert, { providedKeyDer: tlsRsa512KeyDer() });
    expect(res.source).toBe('provided');
    expect(res.modulusVerified).toBe(true);
    const dec = await decryptTlsSession(parse, res.key!);
    expect(text(dec.s2cPlain)).toContain(TLS_RSA512_FLAG);
  });

  it('clé fournie fausse + clé introuvable : none avec trace et factordb', async () => {
    const { cert } = certOf(tlsRsa512Pcap());
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 512 });
    const other = new Uint8Array(privateKey.export({ type: 'pkcs1', format: 'der' }));
    const res = await findRsaKey(cert, { providedKeyDer: other, budgetMs: 800 });
    expect(res.warnings.join(' ')).toContain('its modulus is not the one of the certificate');
    expect(res.source).toBe('none');
    expect(res.key).toBeUndefined();
    expect(res.modulusVerified).toBe(false);
    expect(res.factordbCommand.startsWith('curl "http://factordb.com/api?query=')).toBe(true);
    expect(res.factordbCommand).toContain(res.nDecimal);
    expect(res.steps.length).toBeGreaterThan(0);
  });
});

describe('reconstructFromPQ', () => {
  const n = BigInt(TLS_WEAK_N_DEC);
  const p = BigInt(TLS_WEAK_P_DEC);
  const q = BigInt(TLS_WEAK_Q_DEC);

  it('reconstruit un d fonctionnel', () => {
    const key = reconstructFromPQ(n, 65537n, p, q);
    expect(key.d).toBeGreaterThan(0n);
    expect(modPow(modPow(123456789n, 65537n, n), key.d, n)).toBe(123456789n);
  });

  it('refuse p*q !== n', () => {
    expect(() => reconstructFromPQ(n, 65537n, p, q + 2n)).toThrow();
  });
});
