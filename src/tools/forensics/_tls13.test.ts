import { describe, expect, it } from 'vitest';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { parseTls } from './_tls-handshake';
import { parseKeylog } from './_tls-keylog';
import { TLS13_FLAG, TLS13_KEYLOG, tls13Pcap } from './_tls-fixtures-tls13';
import { decryptTls13 } from './_tls13';

function fixtureParse() {
  const cap = readCapture(tls13Pcap());
  const f = new FragmentTable();
  const s = buildStreams(cap.packets.map((p) => decodePacket(p, f)))[0]!;
  return parseTls(s.c2s, s.s2c);
}

describe('TLS 1.3 keylog decryption', () => {
  it('recognises a TLS 1.3 suite', () => {
    expect(fixtureParse().handshake.cipherSuite).toMatchObject({ id: 0x1301, tls13: true });
  });

  it('recovers the flag from the application data', async () => {
    const res = await decryptTls13(fixtureParse(), parseKeylog(TLS13_KEYLOG));
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS13_FLAG);
    expect(res.records.some((r) => r.contentType === 22)).toBe(true);
  });

  it('refuses an incomplete keylog', async () => {
    const partial = parseKeylog(TLS13_KEYLOG).filter((e) => !e.label.includes('_TRAFFIC_SECRET_0'));
    const res = await decryptTls13(fixtureParse(), partial);
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('no application traffic secrets');
  });
});
