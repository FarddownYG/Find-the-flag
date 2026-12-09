import { describe, expect, it } from 'vitest';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { loadRsaPrivateKey } from './_pem';
import { decryptTlsSession } from './_tls-decrypt';
import {
  TLS_CLASSIC_FLAG,
  tlsClassicKeyDer,
  TLS_CLASSIC_MASTER_SECRET_HEX,
  tlsClassicPcap,
} from './_tls-fixtures-classic';
import { parseTls } from './_tls-handshake';

const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('TLS 1.0 classique (sans EMS ni EtM), générateur de référence indépendant', () => {
  it('recovers master secret and flag', async () => {
    const cap = readCapture(tlsClassicPcap());
    const f = new FragmentTable();
    const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
    const s = streams[0]!;
    const parse = parseTls(s.c2s, s.s2c);
    const res = await decryptTlsSession(parse, loadRsaPrivateKey(tlsClassicKeyDer()));
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(toHex(res.masterSecret!)).toBe(TLS_CLASSIC_MASTER_SECRET_HEX.toLowerCase());
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_CLASSIC_FLAG);
  });
});
