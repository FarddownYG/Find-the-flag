import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bytesToLong, longToBytes, modPow } from '../crypto/_bigint';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { loadRsaPrivateKey } from './_pem';
import { decryptTlsSession, rsaDecryptPkcs1 } from './_tls-decrypt';
import {
  TLS_RSA512_FLAG,
  TLS_RSA512_KEY_PEM,
  TLS_RSA512_MASTER_SECRET_HEX,
  tlsRsa512Pcap,
} from './_tls-fixtures';
import { parseTls } from './_tls-handshake';

const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function fixtureParse() {
  const cap = readCapture(tlsRsa512Pcap());
  const f = new FragmentTable();
  const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
  const s = streams[0]!;
  return parseTls(s.c2s, s.s2c);
}

describe('TLS RSA key exchange decryption', () => {
  it('recovers master secret and flag end to end', async () => {
    const res = await decryptTlsSession(fixtureParse(), loadRsaPrivateKey(TLS_RSA512_KEY_PEM));
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(toHex(res.masterSecret!)).toBe(TLS_RSA512_MASTER_SECRET_HEX.toLowerCase());
    expect(res.preMaster!.length).toBe(48);
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_RSA512_FLAG);
  });

  it('rsaDecryptPkcs1 round-trips a PKCS#1 type 2 block', () => {
    const key = loadRsaPrivateKey(TLS_RSA512_KEY_PEM);
    const k = longToBytes(key.n).length;
    const payload = Uint8Array.from({ length: 48 }, (_, i) => i + 1);
    const em = new Uint8Array(k);
    em[1] = 2;
    em.fill(0xa5, 2, k - 49);
    em[k - 49] = 0;
    em.set(payload, k - 48);
    const ct = longToBytes(modPow(bytesToLong(em), key.e, key.n));
    expect(rsaDecryptPkcs1(ct, key)).toEqual(payload);
  });

  it('fails cleanly with a wrong key', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 512 });
    const jwk = privateKey.export({ format: 'jwk' });
    const big = (s: string | undefined): bigint => bytesToLong(Buffer.from(s ?? '', 'base64url'));
    const res = await decryptTlsSession(fixtureParse(), { n: big(jwk.n), d: big(jwk.d) });
    expect(res.ok).toBe(false);
    expect(res.reason).toBeTruthy();
  });
});
