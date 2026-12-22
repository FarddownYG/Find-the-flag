import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import { fromBase64, utf8Encode } from '../../lib/bytes';
import { asRep, asReq, buildKerberosPcap, tgsRep } from './_krb5-fixtures';
import { extractKerberos } from './_krb5';
import { extractNtlm } from './_ntlm';
import { analyze } from './_pcap-analyze';
import { findFlagHits } from './_pcap-extract';
import { extractWpa } from './_wpa';
import { mouseMoves } from './_usb-hid';
import { buildFilter, explainFilter } from './_wireshark';
import { parsePackets } from './_packet-dump';
import covertTool from './covert-channels';
import kerberosTool from './kerberos-extract';
import ouiTool from './oui-lookup';
import { OPENSSL_SESSIONS } from './_tls-fixtures-openssl';
import tlsTool from './tls-decrypt';

// Regressions found by running the network tools against tools FTF did not write (scapy, impacket,
// openssl, hashcat and John sources). Captures are built byte by byte here; every expected value is
// a constant with its origin.

const hex = (s: string): Uint8Array =>
  Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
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

describe('NTLM hashes', () => {
  // MS-NLMP 4.2.4 (NTLMv2 test vectors): User / Domain / Password, challenge 0123456789abcdef.
  const PROOF = '68cd0ab851e51c96aabc927bebef6a1c';
  const BLOB =
    '01010000000000000000000000000000aaaaaaaaaaaaaaaa0000000002000c0044006f006d00610069006e00' +
    '01000c005300650072007600650072000000000000000000';
  const utf16 = (s: string) => new Uint8Array(Buffer.from(s, 'utf16le'));
  const SIG = [...ascii('NTLMSSP'), 0];
  const le16 = (n: number) => [n & 255, n >> 8];

  const challenge = cat(
    SIG,
    le32(2),
    [0, 0, 0, 0],
    le32(56),
    le32(0xe2028233),
    hex('0123456789abcdef'),
    new Uint8Array(24),
  );
  /** AUTHENTICATE_MESSAGE with the Unicode flag set. */
  const authenticate = (user: string): Uint8Array => {
    const parts = [
      new Uint8Array(24),
      hex(PROOF + BLOB),
      utf16('Domain'),
      utf16(user),
      utf16('PC'),
    ];
    let at = 72;
    const fields = parts.map((p) => {
      const f = [...le16(p.length), ...le16(p.length), ...le32(at)];
      at += p.length;
      return f;
    });
    const session = [0, 0, 0, 0, ...le32(at)];
    return cat(SIG, le32(3), ...fields, session, le32(0xe2028233), new Uint8Array(8), ...parts);
  };
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
  const lines = (cap: Uint8Array) => extractNtlm(cap).lines.map((l) => l.line);

  it('reads the Base64 messages of an HTTP / WinRM login', () => {
    const cap = conversation(80, [
      [1, ascii(`HTTP/1.1 401 U\r\nWWW-Authenticate: NTLM ${b64(challenge)}\r\n\r\n`)],
      [0, ascii(`GET / HTTP/1.1\r\nAuthorization: Negotiate ${b64(authenticate('User'))}\r\n\r\n`)],
    ]);
    expect(lines(cap)).toEqual([`User::Domain:0123456789abcdef:${PROOF}:${BLOB}`]);
  });

  it('reads a user name outside Latin-1', () => {
    const cap = conversation(445, [
      [1, challenge],
      [0, authenticate('Админ')],
    ]);
    expect(lines(cap)).toEqual([`Админ::Domain:0123456789abcdef:${PROOF}:${BLOB}`]);
  });
});

describe('pcap decoding', () => {
  const v6 = (next: number, body: Uint8Array): Uint8Array => {
    const addr = (last: number) => [0x20, 1, 0xd, 0xb8, ...new Array<number>(11).fill(0), last];
    return cat([0x60, 0, 0, 0], be16(body.length), [next, 64], addr(1), addr(2), body);
  };
  const fragment = (offset: number, more: boolean, data: Uint8Array): Uint8Array =>
    v6(44, cat([17, 0], be16(offset | (more ? 1 : 0)), be32(0xcafe), data));
  const udp = (data: Uint8Array) =>
    cat(be16(1234), be16(9999), be16(8 + data.length), [0, 0], data);
  const text = ascii(`${'x'.repeat(40)} flag{v6_fragment}`);
  const flags = (cap: Uint8Array) => findFlagHits(analyze(cap)).map((f) => f.flag);

  it('puts IPv6 fragments back together, in any order (RFC 8200)', () => {
    const d = udp(text);
    const cap = pcap(101, [
      fragment(48, false, d.subarray(48)),
      fragment(0, true, d.subarray(0, 48)),
    ]);
    expect(flags(cap)).toEqual(['flag{v6_fragment}']);
    // An atomic fragment is a whole datagram (RFC 6946).
    expect(flags(pcap(101, [fragment(0, false, d)]))).toEqual(['flag{v6_fragment}']);
  });

  it('keeps every byte carried by a SYN', () => {
    // RFC 9293 3.4: the SYN takes the first sequence number, so its data starts at ISN + 1.
    const cap = pcap(101, [
      ipv4(A, B, 6, tcp(5000, 80, 0, 0x02, ascii('flag{in_the_'))),
      ipv4(A, B, 6, tcp(5000, 80, 13, 0x18, ascii('syn}'))),
    ]);
    const [s] = analyze(cap).streams;
    expect(Buffer.from(s!.c2s).toString()).toBe('flag{in_the_syn}');
    expect(s!.missingBytes).toBe(0);
  });
});

describe('HTTP in a capture', () => {
  it('matches a HEAD answer to its request after a 100 Continue', () => {
    // RFC 9110 15.2: a 1xx reply is interim, the final answer still follows.
    const cap = conversation(80, [
      [0, ascii('POST /up HTTP/1.1\r\nHost: h\r\nContent-Length: 0\r\n\r\n')],
      [1, ascii('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nContent-Length: 0\r\n\r\n')],
      [0, ascii('HEAD /x HTTP/1.1\r\nHost: h\r\n\r\nGET /y HTTP/1.1\r\nHost: h\r\n\r\n')],
      [1, ascii('HTTP/1.1 200 OK\r\nContent-Length: 5000\r\n\r\n')],
      [1, ascii('HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\nno')],
    ]);
    const seen = analyze(cap)
      .http()
      .map((x) => [x.request?.uri, x.response?.status, x.response?.body.length]);
    expect(seen).toEqual([
      ['/up', 201, 0],
      ['/x', 200, 0],
      ['/y', 404, 2],
    ]);
  });

  it('keeps accents in a Basic login', () => {
    // base64 of UTF-8 "admin:pässword" (Python base64.b64encode)
    const cap = conversation(80, [
      [0, ascii('GET / HTTP/1.1\r\nAuthorization: Basic YWRtaW46cMOkc3N3b3Jk\r\n\r\n')],
    ]);
    expect(analyze(cap).credentials()[0]).toMatchObject({ user: 'admin', secret: 'pässword' });
  });
});

describe('WPA handshakes', () => {
  // IEEE 802.11 key derivation done here with node:crypto; a line is right when the passphrase
  // gives back its MIC.
  const [AP, STA] = [hex('0200000000a1'), hex('0200000000b2')];
  const SSID = 'ftflab';
  const nonce = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

  function mic(anonce: Uint8Array, snonce: Uint8Array, frame: Uint8Array): Uint8Array {
    const pmk = pbkdf2Sync('ftfwifi1', SSID, 4096, 32, 'sha1');
    const sort = (a: Uint8Array, b: Uint8Array) =>
      Buffer.compare(a, b) < 0 ? cat(a, b) : cat(b, a);
    const ptk = createHmac('sha1', pmk)
      .update(cat(ascii('Pairwise key expansion\0'), sort(AP, STA), sort(anonce, snonce), [0]))
      .digest();
    return new Uint8Array(
      createHmac('sha1', ptk.subarray(0, 16)).update(frame).digest().subarray(0, 16),
    );
  }
  function eapol(info: number, n: Uint8Array, replay: number, key?: [Uint8Array, Uint8Array]) {
    const zeros = new Uint8Array(48);
    const body = cat([2], be16(info), be16(16), [0, 0, 0, 0], be32(replay), n, zeros, [0, 0]);
    const f = cat([2, 3], be16(body.length), body);
    if (key) f.set(mic(key[0], key[1], f), 81);
    return f;
  }
  const frame = (fromAp: boolean, f: Uint8Array): Uint8Array =>
    cat(
      [0x08, fromAp ? 2 : 1, 0, 0],
      ...(fromAp ? [STA, AP, AP] : [AP, STA, AP]),
      [0, 0],
      hex('aaaa03000000888e'),
      f,
    );
  const beacon = cat(
    [0x80, 0, 0, 0],
    hex('ffffffffffff'),
    AP,
    AP,
    new Uint8Array(14),
    [0, SSID.length],
    ascii(SSID),
  );
  const ZERO = new Uint8Array(32);
  /** Messages 1 to 4 of one handshake, replay counters r, r, r+1, r+1. */
  const shake = (a: string, s: string, r: number): Uint8Array[] => {
    const [an, sn] = [nonce(a), nonce(s)];
    return [
      frame(true, eapol(0x8a, an, r)),
      frame(false, eapol(0x10a, sn, r, [an, sn])),
      frame(true, eapol(0x3ca, an, r + 1, [an, sn])),
      frame(false, eapol(0x30a, ZERO, r + 1, [an, sn])),
    ];
  };
  /** [message pair, does the passphrase give the MIC?] of each hc22000 line. */
  const check = (frames: Uint8Array[]) =>
    extractWpa(pcap(105, [beacon, ...frames])).lines.map(({ line }) => {
      const f = line.split('*');
      const e = hex(f[7]!);
      return [f[8], Buffer.from(mic(hex(f[6]!), e.subarray(17, 49), e)).toString('hex') === f[2]];
    });

  it('gives one crackable line, not a message 4 without its SNonce', () => {
    expect(check(shake('a1', 's1', 1))).toEqual([['00', true]]);
  });

  it('never mixes the ANonce of two handshakes of the same station', () => {
    const both = [...shake('a1', 's1', 1), ...shake('a2', 's2', 1)];
    expect(check(both)).toEqual([
      ['00', true],
      ['00', true],
    ]);
    // A lone message 1, then a full handshake.
    expect(check([shake('a1', 's1', 1)[0]!, ...shake('a2', 's2', 5)])).toEqual([['00', true]]);
  });

  it('uses message 3 when message 1 was missed (pair 02)', () => {
    expect(check(shake('a1', 's1', 1).slice(1))).toEqual([['02', true]]);
  });

  it('says that a WPA3 handshake holds no passphrase hash', () => {
    const an = nonce('a');
    const r = extractWpa(pcap(105, [beacon, frame(true, eapol(0x88, an, 1))]));
    expect(r.lines).toEqual([]);
    expect(r.problems.map((p) => p.text)).toEqual(['notPsk']);
  });
});

describe('USB mouse report layouts', () => {
  // The same path in the usual report layouts (HID 1.11 boot mouse, then real devices with a
  // report ID and/or 16-bit axes): Auto must read the same moves every time.
  const s8 = (v: number) => [v & 255];
  const s16 = (v: number) => [v & 255, (v >> 8) & 255];
  const path = Array.from({ length: 200 }, (_, i) => ({
    buttons: Math.floor(i / 50) % 2,
    dx: Math.round(6 * Math.cos(i / 20)),
    dy: Math.round(6 * Math.sin(i / 20)),
  }));
  it.each([
    ['b8', (b: number, x: number, y: number) => [b, ...s8(x), ...s8(y), 0]],
    ['id-b8', (b: number, x: number, y: number) => [1, b, ...s8(x), ...s8(y), 0]],
    ['b16', (b: number, x: number, y: number) => [b, ...s16(x), ...s16(y), 0]],
    ['b-pad-16', (b: number, x: number, y: number) => [b, 0, ...s16(x), ...s16(y), 0, 0]],
    ['id-b16', (b: number, x: number, y: number) => [2, b, ...s16(x), ...s16(y), 0]],
  ] as const)('%s', (format, enc) => {
    const reports = path.map((p, no) => ({
      no,
      source: 'lines',
      data: Uint8Array.from(enc(p.buttons, p.dx, p.dy)),
    }));
    const r = mouseMoves(reports, 'auto');
    expect(r.format).toBe(format);
    expect(r.moves.map((m) => m.dx + 0)).toEqual(path.map((p) => p.dx + 0));
    expect(r.moves.map((m) => m.dy + 0)).toEqual(path.map((p) => p.dy + 0));
    expect(r.moves.map((m) => m.buttons)).toEqual(path.map((p) => p.buttons));
  });
});

describe('MAC addresses in pasted output', () => {
  const run = async (line: string) => resultToText(await ouiTool.run(line, {}));

  it('does not read an IPv4 address or a time as an OUI', async () => {
    // Linux `ip neigh`, Windows `arp -a`, tcpdump -e
    for (const line of [
      '10.0.2.15 dev eth0 lladdr 08:00:27:12:35:02 REACHABLE',
      '  10.0.2.15             08-00-27-12-35-02     dynamic',
      '12:34:56 08:00:27:12:35:02',
    ]) {
      const text = await run(line);
      expect(text).toContain('MAC: 08:00:27:12:35:02');
      expect(text).not.toMatch(/10:02:15|12:34:56/);
    }
    await expect(run('10.0.2.15')).rejects.toThrow('No MAC address');
  });

  it('reads the macOS spelling without leading zeros, and brackets', async () => {
    expect(await run('? (192.168.1.1) at 0:1b:63:84:5:e6 on en0')).toContain('00:1b:63:84:05:e6');
    expect(await run('dst=(00:00:0c:aa:bb:cc)')).toContain('00:00:0c:aa:bb:cc');
    expect(await run('0x001b638445e6')).toContain('00:1b:63:84:45:e6');
  });
});

describe('Wireshark filters', () => {
  it('states what != does today', () => {
    // Wireshark 3.6 release notes: "a != b" now always has the same meaning as "!(a == b)".
    for (const f of ['ip.addr != 10.0.0.1', 'tcp.port != 80']) {
      const [w] = explainFilter(f).warnings;
      expect(w).toContain('Since Wireshark 3.6 it hides x on both sides');
    }
  });

  it('builds filters Wireshark reads as meant', () => {
    expect(buildFilter('host fe80::1').filter).toBe('ipv6.addr == fe80::1');
    expect(buildFilter('src host 2001:db8::1').filter).toBe('ipv6.src == 2001:db8::1');
    expect(buildFilter('host 10.0.0.1\ntcp.port == 80 || tcp.port == 443').filter).toBe(
      'ip.addr == 10.0.0.1 && (tcp.port == 80 || tcp.port == 443)',
    );
    expect(buildFilter('http.request.uri contains "rock and roll, baby" and tcp').filter).toBe(
      'http.request.uri contains "rock and roll, baby" && tcp',
    );
    expect(buildFilter('tcp.port in {80, 443}').filter).toBe('tcp.port in {80, 443}');
    expect(buildFilter('tcp port 80 and port 53').filter).toBe(
      'tcp.port == 80 && (tcp.port == 53 || udp.port == 53)',
    );
  });
});

describe('TLS 1.2 sessions recorded with OpenSSL', () => {
  const run = async (cap: Uint8Array, keylog: string) =>
    resultToText(
      await tlsTool.run(
        { bytes: cap },
        { key: { name: 'k.keylog', bytes: utf8Encode(keylog) }, budget: 0 },
      ),
    );

  // AES-CBC-SHA needs the SHA-256 PRF in TLS 1.2; the last one starts after a proxy CONNECT.
  it.each(OPENSSL_SESSIONS.map((s) => [s.cipher, s] as const))('%s', async (_name, s) => {
    const text = await run(fromBase64(s.pcapB64), s.keylog);
    expect(text).toContain(s.flag);
    expect(text).toContain('question');
  });

  it('names a cipher suite it cannot decrypt instead of saying there is no TLS', async () => {
    // ServerHello choosing TLS_RSA_WITH_AES_128_CCM (0xc09c, RFC 6655).
    const hello = cat([2, 0, 0, 38, 3, 3], new Uint8Array(32), [0, 0xc0, 0x9c, 0]);
    const cap = conversation(443, [[1, cat([22, 3, 3, 0, hello.length], hello)]]);
    const text = await run(cap, '');
    expect(text).toContain('unknown cipher suite 0xc09c');
    expect(text).not.toContain('No TLS session');
  });
});

describe('packet dumps as tools print them', () => {
  const packet = cat(
    ipv4(A, B, 17, cat([0, 1, 0, 2, 0, 92, 0, 0], new Uint8Array(80), ascii('done'))),
  );
  const row = (i: number, sep: string) =>
    Array.from(packet.subarray(i, i + 16), (b) => b.toString(16).padStart(2, '0')).join(sep);

  it('writes the "*" rows of hexdump -C out again', () => {
    // hexdump(1): without -v, "*" stands for any number of rows identical to the row above.
    const dump = [
      `00000000  ${row(0, ' ')}  |E..p....@.......|`,
      `00000010  ${row(16, ' ')}  |.........\\......|`,
      `00000020  ${row(32, ' ')}  |................|`,
      '*',
      `00000060  ${row(96, ' ')}  |............done|`,
      '00000070',
    ].join('\n');
    expect(parsePackets(dump)).toEqual([packet]);
  });

  it('skips the summary line tcpdump -X prints above each packet', () => {
    const one = [
      '12:00:00.000000 IP 10.0.0.1.1 > 10.0.0.2.2: UDP, length 84',
      ...[0, 16, 32, 48, 64, 80, 96].map(
        (i) => `\t0x${i.toString(16).padStart(4, '0')}:  ${row(i, '')}  ................`,
      ),
    ].join('\n');
    expect(parsePackets(`${one}\n${one}`)).toEqual([packet, packet]);
  });
});

describe('covert channels', () => {
  const FLAG = 'flag{covert}';
  const run = async (cap: Uint8Array) =>
    resultToText(await covertTool.run({ bytes: cap }, { flag: '' }));
  const withId = (id: number) => {
    const p = ipv4(A, B, 17, cat([0, 1, 0, 2, 0, 8, 0, 0]));
    p[5] = id;
    return p;
  };

  it('reads captures made with tcpdump -i any (LINUX_SLL2) and on a BSD loopback', async () => {
    // tcpdump.org link types 276 (20-byte header, protocol first) and 0 (4-byte family).
    const sll2 = cat([8, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 6], new Uint8Array(8));
    for (const [link, head] of [
      [276, sll2],
      [0, Uint8Array.of(2, 0, 0, 0)],
    ] as const) {
      const cap = pcap(
        link,
        Array.from(ascii(FLAG), (c) => cat(head, withId(c))),
      );
      expect(await run(cap)).toContain(`Flag ${FLAG} in IPv4 Identification`);
    }
  });

  it('reads a byte sent as the length of the data (ping -s)', async () => {
    const cap = pcap(
      101,
      Array.from(ascii(FLAG), (c) =>
        ipv4(A, B, 1, cat([8, 0, 0, 0, 0, 1, 0, 1], new Uint8Array(c))),
      ),
    );
    expect(await run(cap)).toContain(`Flag ${FLAG} in Payload length`);
  });
});
