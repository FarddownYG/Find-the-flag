import { describe, expect, it } from 'vitest';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { loadRsaPrivateKey } from './_pem';
import { decryptTlsSession, decryptTlsSessionWithMaster } from './_tls-decrypt';
import {
  TLS_GCM_FLAG,
  TLS_GCM_MASTER_SECRET_HEX,
  tlsGcmKeyDer,
  tlsGcmPcap,
} from './_tls-fixtures-gcm';
import { TLS_RSA512_FLAG, tlsRsa512KeyDer, tlsRsa512Pcap } from './_tls-fixtures';
import { parseTls } from './_tls-handshake';

const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): Uint8Array =>
  Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

function parseOf(pcap: Uint8Array) {
  const cap = readCapture(pcap);
  const f = new FragmentTable();
  const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
  const s = streams[0]!;
  return parseTls(s.c2s, s.s2c);
}

describe('TLS 1.2 RSA AES-128-GCM', () => {
  it('negotiates a GCM suite with RSA key exchange', () => {
    const suite = parseOf(tlsGcmPcap()).handshake.cipherSuite;
    expect(suite?.aead).toBe(true);
    expect(suite?.kx).toBe('RSA');
  });

  it('keylog route decrypts the flag', async () => {
    const res = await decryptTlsSessionWithMaster(
      parseOf(tlsGcmPcap()),
      fromHex(TLS_GCM_MASTER_SECRET_HEX),
    );
    expect(res.reason).toBeUndefined();
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_GCM_FLAG);
  });

  it('RSA route recovers the extended master secret (SHA-256 session hash) and the flag', async () => {
    const res = await decryptTlsSession(parseOf(tlsGcmPcap()), loadRsaPrivateKey(tlsGcmKeyDer()));
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(toHex(res.masterSecret!)).toBe(TLS_GCM_MASTER_SECRET_HEX.toLowerCase());
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_GCM_FLAG);
  });

  it('still decrypts the legacy TLS 1.0 CBC fixture', async () => {
    const res = await decryptTlsSession(
      parseOf(tlsRsa512Pcap()),
      loadRsaPrivateKey(tlsRsa512KeyDer()),
    );
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_RSA512_FLAG);
  });
});
