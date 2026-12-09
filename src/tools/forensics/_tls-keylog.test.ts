import { describe, expect, it } from 'vitest';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams } from './_pcap-streams';
import { decryptTlsSessionWithMaster } from './_tls-decrypt';
import {
  TLS_RSA512_CLIENT_RANDOM_HEX,
  TLS_RSA512_FLAG,
  TLS_RSA512_MASTER_SECRET_HEX,
  tlsRsa512Pcap,
} from './_tls-fixtures';
import { parseTls } from './_tls-handshake';
import { hasTls13Secrets, masterForClientRandom, parseKeylog } from './_tls-keylog';

const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function fixtureParse() {
  const cap = readCapture(tlsRsa512Pcap());
  const f = new FragmentTable();
  const streams = buildStreams(cap.packets.map((p) => decodePacket(p, f)));
  const s = streams[0]!;
  return parseTls(s.c2s, s.s2c);
}

const KEYLOG = `CLIENT_RANDOM ${TLS_RSA512_CLIENT_RANDOM_HEX} ${TLS_RSA512_MASTER_SECRET_HEX}\n`;

describe('TLS keylog route', () => {
  it('parses a CLIENT_RANDOM line', () => {
    const e = parseKeylog(KEYLOG);
    expect(e).toHaveLength(1);
    expect(e[0]!.label).toBe('CLIENT_RANDOM');
    expect(e[0]!.clientRandom.length).toBe(32);
    expect(e[0]!.secret.length).toBe(48);
  });

  it('decrypts the flag from the keylog without the private key', async () => {
    const parse = fixtureParse();
    const master = masterForClientRandom(parseKeylog(KEYLOG), parse.handshake.clientRandom!);
    expect(master).not.toBeNull();
    expect(toHex(master!)).toBe(TLS_RSA512_MASTER_SECRET_HEX.toLowerCase());
    const res = await decryptTlsSessionWithMaster(parse, master!);
    expect(res.reason).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(res.preMaster).toBeUndefined();
    expect(new TextDecoder().decode(res.s2cPlain)).toContain(TLS_RSA512_FLAG);
  });

  it('ignores comments and blanks and detects TLS 1.3 labels', () => {
    const r = 'ab'.repeat(32);
    const text = `# SSL/TLS secrets log file\n\n${KEYLOG}SERVER_TRAFFIC_SECRET_0 ${r} ${'cd'.repeat(48)}\n`;
    const e = parseKeylog(text);
    expect(e).toHaveLength(2);
    expect(hasTls13Secrets(e)).toBe(true);
    expect(hasTls13Secrets(parseKeylog(KEYLOG))).toBe(false);
  });

  it('returns null for an unknown client random', () => {
    expect(masterForClientRandom(parseKeylog(KEYLOG), new Uint8Array(32))).toBeNull();
  });
});
