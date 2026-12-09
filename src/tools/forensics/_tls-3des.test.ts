import { describe, expect, it } from 'vitest';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { loadRsaPrivateKey } from './_pem';
import { decryptTlsSession, decryptTlsSessionWithMaster } from './_tls-decrypt';
import {
  TLS_3DES_CLIENT_RANDOM_HEX,
  TLS_3DES_FLAG,
  TLS_3DES_MASTER_SECRET_HEX,
  tls3desKeyDer,
  tls3desPcap,
} from './_tls-fixtures-3des';
import { TLS_RSA512_FLAG, tlsRsa512KeyDer, tlsRsa512Pcap } from './_tls-fixtures';
import { TLS_GCM_FLAG, tlsGcmKeyDer, tlsGcmPcap } from './_tls-fixtures-gcm';
import { parseTls } from './_tls-handshake';
import { masterForClientRandom, parseKeylog } from './_tls-keylog';

const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function parseOf(pcap: Uint8Array) {
  const cap = readCapture(pcap);
  const f = new FragmentTable();
  const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
  const s = streams[0]!;
  return parseTls(s.c2s, s.s2c);
}

describe('TLS 1.0 RSA 3DES-EDE-CBC-SHA (0x000A), générateur de référence node:crypto', () => {
  it('negotiates the 3DES suite', () => {
    expect(parseOf(tls3desPcap()).handshake.cipherSuite?.enc).toBe('3DES_EDE_CBC');
  });

  it('RSA route recovers master secret and flag', async () => {
    const res = await decryptTlsSession(parseOf(tls3desPcap()), loadRsaPrivateKey(tls3desKeyDer()));
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(toHex(res.masterSecret!)).toBe(TLS_3DES_MASTER_SECRET_HEX.toLowerCase());
    expect(text(res.s2cPlain!)).toContain(TLS_3DES_FLAG);
  });

  it('keylog route recovers the flag', async () => {
    const parse = parseOf(tls3desPcap());
    const keylog = `CLIENT_RANDOM ${TLS_3DES_CLIENT_RANDOM_HEX} ${TLS_3DES_MASTER_SECRET_HEX}\n`;
    const master = masterForClientRandom(parseKeylog(keylog), parse.handshake.clientRandom!);
    expect(master).not.toBeNull();
    const res = await decryptTlsSessionWithMaster(parse, master!);
    expect(res.ok).toBe(true);
    expect(text(res.s2cPlain!)).toContain(TLS_3DES_FLAG);
  });

  it('does not regress AES-CBC and AES-GCM', async () => {
    const aes = await decryptTlsSession(
      parseOf(tlsRsa512Pcap()),
      loadRsaPrivateKey(tlsRsa512KeyDer()),
    );
    expect(text(aes.s2cPlain!)).toContain(TLS_RSA512_FLAG);
    const g = await decryptTlsSession(parseOf(tlsGcmPcap()), loadRsaPrivateKey(tlsGcmKeyDer()));
    expect(text(g.s2cPlain!)).toContain(TLS_GCM_FLAG);
  });
});
