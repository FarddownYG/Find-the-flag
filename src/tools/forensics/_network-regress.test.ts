import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import { asRep, asReq, buildKerberosPcap, tgsRep } from './_krb5-fixtures';
import { extractKerberos } from './_krb5';
import { analyze } from './_pcap-analyze';
import kerberosTool from './kerberos-extract';

// Regressions found by running the network tools against tools FTF did not write (scapy, impacket,
// openssl, hashcat and John sources). Captures are built byte by byte here; every expected value is
// a constant with its origin.

const hex = (s: string): Uint8Array =>
  Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const cat = (...parts: ArrayLike<number>[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();

/** Classic little-endian pcap, one packet per second. */
function pcap(link: number, frames: Uint8Array[]): Uint8Array {
  const head = [...le32(0xa1b2c3d4), 2, 0, 4, 0, ...le32(0), ...le32(0), ...le32(262144)];
  const recs = frames.map((f, i) =>
    cat(le32(1700000000 + i), le32(0), le32(f.length), le32(f.length), f),
  );
  return cat(head, le32(link), ...recs);
}

const A = [10, 0, 0, 1];
const B = [10, 0, 0, 2];

function ipv4(src: number[], dst: number[], proto: number, body: Uint8Array): Uint8Array {
  return cat([0x45, 0], be16(20 + body.length), [0, 1, 0, 0, 64, proto, 0, 0], src, dst, body);
}
function tcp(sp: number, dp: number, seq: number, flags: number, data: Uint8Array): Uint8Array {
  return cat(be16(sp), be16(dp), be32(seq), be32(1), [0x50, flags, 16, 0, 0, 0, 0, 0], data);
}

/** Raw-IP capture of one TCP conversation; every message is cut into `mss`-byte segments. */
function conversation(port: number, msgs: [0 | 1, Uint8Array][], mss = 1460): Uint8Array {
  const seq = [1000, 5000];
  const frames: Uint8Array[] = [];
  const send = (dir: 0 | 1, flags: number, data: Uint8Array) => {
    const seg =
      dir === 0
        ? ipv4(A, B, 6, tcp(40000, port, seq[0]!, flags, data))
        : ipv4(B, A, 6, tcp(port, 40000, seq[1]!, flags, data));
    frames.push(seg);
    seq[dir]! += data.length + (flags & 2 ? 1 : 0);
  };
  send(0, 0x02, new Uint8Array(0));
  send(1, 0x12, new Uint8Array(0));
  for (const [dir, m] of msgs)
    for (let i = 0; i < m.length; i += mss) send(dir, 0x18, m.subarray(i, i + mss));
  return pcap(101, frames);
}

describe('Kerberos hashes', () => {
  // hashcat module_07500.c ST_HASH (password "hashcat"): <36-byte enc timestamp><16-byte checksum>.
  const HC_7500 =
    '5cbb0c882a2b26956e81644edbdb746326f4f5f0e947144fb3095dffe4b4b03e854fc1d6' +
    '31323632303636373330383333353630';

  it('puts the RC4 pre-auth checksum after the timestamp, as mode 7500 reads it', () => {
    const wire = hex(HC_7500.slice(72) + HC_7500.slice(0, 72)); // RFC 4757: checksum first
    const cap = buildKerberosPcap([
      { der: asReq({ user: 'user', realm: 'realm', etype: 23, cipher: wire }), toServer: true },
    ]);
    expect(extractKerberos(analyze(cap).pkts).map((f) => f.hash)).toEqual([
      `$krb5pa$23$user$realm$$${HC_7500}`,
    ]);
  });

  it('finds a ticket spread over several TCP segments', () => {
    const cipher = new Uint8Array(4000).map((_, i) => (i * 7) & 255);
    const der = tgsRep({
      user: 'dave',
      realm: 'EXAMPLE.COM',
      etype: 23,
      cipher,
      spn: ['HTTP', 'web'],
    });
    const cap = conversation(88, [[1, cat(be32(der.length), der)]]);
    const found = extractKerberos(analyze(cap).pkts);
    expect(found.map((f) => [f.mode, f.cipher.length, f.packet])).toEqual([[13100, 4000, 3]]);
  });

  it('writes the AES hashes the way John reads them, next to the hashcat ones', async () => {
    // John: krb5pa-sha1 needs the empty salt field, krb5asrep is salt$edata$checksum
    // (krb5_asrep_common_plug.c), krb5tgs AES is the krb5tgs-sha1 format.
    const cipher = new Uint8Array(60).fill(0x11, 0, 48).fill(0x22, 48);
    const user = 'carol';
    const realm = 'EXAMPLE.COM';
    const cap = buildKerberosPcap([
      { der: asReq({ user, realm, etype: 18, cipher }), toServer: true },
      { der: asRep({ user, realm, etype: 18, cipher }), toServer: false },
      { der: tgsRep({ user, realm, etype: 18, cipher, spn: ['HTTP', 'web'] }), toServer: false },
    ]);
    const [e, c] = ['11'.repeat(48), '22'.repeat(12)];
    const text = resultToText(
      await kerberosTool.run({ bytes: cap }, { crack: false, wordlist: null }),
    );
    expect(text).toContain(`$krb5asrep$18$carol$EXAMPLE.COM$${c}$${e}\n`);
    expect(text).toContain(`$krb5asrep$18$EXAMPLE.COMcarol$${e}$${c}\n`);
    expect(text).toContain(`$krb5pa$18$carol$EXAMPLE.COM$${e}${c}\n`);
    expect(text).toContain(`$krb5pa$18$carol$EXAMPLE.COM$$${e}${c}\n`);
    expect(text).toContain('john --format=krb5tgs-sha1 hash.txt');
    // The AES salt uses the service account, which the ticket does not name.
    expect(text).toContain('account behind HTTP/web');
  });

  it('reads UTF-8 principal names', () => {
    const cipher = new Uint8Array(56);
    const cap = buildKerberosPcap([
      { der: asReq({ user: 'rené', realm: 'EXAMPLE.COM', etype: 18, cipher }), toServer: true },
    ]);
    expect(extractKerberos(analyze(cap).pkts)[0]!.user).toBe('rené');
  });
});
