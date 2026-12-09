/**
 * Home-made Kerberos fixtures: a tiny independent DER encoder and a pcap wrapper used to build
 * synthetic AS-REQ / AS-REP / TGS-REP captures for the tests and the committed samples. No real
 * challenge file or flag is ever used — every byte here is generated.
 *
 * The encoder is written separately from the extractor's decoder (`_krb5-asn1.ts`) on purpose:
 * one side builds, the other reads, so a cross-check catches asymmetric mistakes.
 */
import { concatBytes, utf8Encode } from '../../lib/bytes';

// ---------- minimal DER encoder ----------

function len(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  let v = n;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function tlv(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(tag), len(content.length), content);
}

const seq = (...parts: Uint8Array[]) => tlv(0x30, concatBytes(...parts));
/** Constructed context tag [n]. */
const ctx = (n: number, inner: Uint8Array) => tlv(0xa0 | n, inner);

function int(n: number): Uint8Array {
  const bytes: number[] = [];
  let v = n;
  do {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  } while (v > 0);
  if (bytes[0]! & 0x80) bytes.unshift(0); // keep it positive
  return tlv(0x02, Uint8Array.from(bytes));
}

const genStr = (s: string) => tlv(0x1b, utf8Encode(s));
const octet = (b: Uint8Array) => tlv(0x04, b);
const app = (n: number, inner: Uint8Array) => tlv(0x60 | n, inner);
const bitString = (b: Uint8Array) => tlv(0x03, concatBytes(Uint8Array.of(0), b));

function generalizedTime(epochSec: number): Uint8Array {
  const d = new Date(epochSec * 1000);
  const p = (x: number, w = 2) => String(x).padStart(w, '0');
  const s = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(
    d.getUTCHours(),
  )}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x18, utf8Encode(s));
}

// ---------- Kerberos structures ----------

function principalName(type: number, parts: string[]): Uint8Array {
  return seq(ctx(0, int(type)), ctx(1, seq(...parts.map(genStr))));
}

function encryptedData(etype: number, cipher: Uint8Array): Uint8Array {
  return seq(ctx(0, int(etype)), ctx(2, octet(cipher)));
}

export interface AsReqSpec {
  user: string;
  realm: string;
  etype: number;
  /** When set, a PA-ENC-TIMESTAMP padata is included (the crackable pre-auth case). */
  cipher?: Uint8Array;
  till?: number;
}

/** Build an AS-REQ. Without `cipher`, it carries no pre-auth timestamp (and must be ignored). */
export function asReq(spec: AsReqSpec): Uint8Array {
  const body = seq(
    ctx(0, bitString(Uint8Array.of(0, 0x40, 0x00, 0x00))), // kdc-options
    ctx(1, principalName(1, [spec.user])),
    ctx(2, genStr(spec.realm)),
    ctx(5, generalizedTime(spec.till ?? 1700000000)),
    ctx(7, int(0x1234abcd)),
    ctx(8, seq(int(spec.etype))),
  );
  const parts = [ctx(1, int(5)), ctx(2, int(10))];
  if (spec.cipher) {
    const pa = seq(ctx(1, int(2)), ctx(2, octet(encryptedData(spec.etype, spec.cipher))));
    parts.push(ctx(3, seq(pa)));
  }
  parts.push(ctx(4, body));
  return app(10, seq(...parts));
}

export interface RepSpec {
  user: string;
  realm: string;
  etype: number;
  cipher: Uint8Array;
  /** TGS-REP service principal, e.g. ["HTTP", "web.example.com"]. */
  spn?: string[];
  ticketEtype?: number;
}

/** Build an AS-REP (app 11): its enc-part is the AS-REP roasting target. */
export function asRep(spec: RepSpec): Uint8Array {
  return app(
    11,
    seq(
      ctx(0, int(5)),
      ctx(1, int(11)),
      ctx(3, genStr(spec.realm)),
      ctx(4, principalName(1, [spec.user])),
      ctx(5, ticket(spec.realm, spec.spn ?? ['krbtgt', spec.realm], spec.etype, octetFill(16))),
      ctx(6, encryptedData(spec.etype, spec.cipher)),
    ),
  );
}

/** Build a TGS-REP (app 13): the ticket's enc-part is the Kerberoasting target. */
export function tgsRep(spec: RepSpec): Uint8Array {
  const tEtype = spec.ticketEtype ?? spec.etype;
  return app(
    13,
    seq(
      ctx(0, int(5)),
      ctx(1, int(13)),
      ctx(3, genStr(spec.realm)),
      ctx(4, principalName(1, [spec.user])),
      ctx(5, ticket(spec.realm, spec.spn ?? ['HTTP', 'web.example.com'], tEtype, spec.cipher)),
      ctx(6, encryptedData(spec.etype, octetFill(24))),
    ),
  );
}

function ticket(realm: string, spn: string[], etype: number, cipher: Uint8Array): Uint8Array {
  return app(
    1,
    seq(
      ctx(0, int(5)),
      ctx(1, genStr(realm)),
      ctx(2, principalName(2, spn)),
      ctx(3, encryptedData(etype, cipher)),
    ),
  );
}

function octetFill(n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 37 + 11) & 0xff;
  return b;
}

// ---------- pcap wrapper (IPv4 / UDP on port 88) ----------

const ip4 = (s: string) => Uint8Array.from(s.split('.').map(Number));

function checksum(buf: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i += 2)
    sum += (buf[i]! << 8) | (i + 1 < buf.length ? buf[i + 1]! : 0);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}

function udpIp(
  src: string,
  dst: string,
  sport: number,
  dport: number,
  payload: Uint8Array,
): Uint8Array {
  const udpLen = 8 + payload.length;
  const udp = concatBytes(
    Uint8Array.of((sport >> 8) & 0xff, sport & 0xff, (dport >> 8) & 0xff, dport & 0xff),
    Uint8Array.of((udpLen >> 8) & 0xff, udpLen & 0xff, 0, 0),
    payload,
  );
  const total = 20 + udp.length;
  const ip = new Uint8Array(20);
  ip.set([0x45, 0x00, (total >> 8) & 0xff, total & 0xff, 0x10, 0x00, 0x40, 0x00, 0x40, 17, 0, 0]);
  ip.set(ip4(src), 12);
  ip.set(ip4(dst), 16);
  const ipsum = checksum(ip);
  ip[10] = (ipsum >> 8) & 0xff;
  ip[11] = ipsum & 0xff;
  return concatBytes(ip, udp);
}

function ethernet(payload: Uint8Array): Uint8Array {
  const dst = Uint8Array.of(0x52, 0x54, 0x00, 0x11, 0x22, 0x33);
  const src = Uint8Array.of(0x52, 0x54, 0x00, 0xaa, 0xbb, 0xcc);
  const frame = concatBytes(dst, src, Uint8Array.of(0x08, 0x00), payload);
  return frame.length < 60 ? concatBytes(frame, new Uint8Array(60 - frame.length)) : frame;
}

export interface KrbPacket {
  der: Uint8Array;
  /** true = client→KDC (AS/TGS-REQ), false = KDC→client (AS/TGS-REP). */
  toServer: boolean;
  time?: number;
}

/** Wrap Kerberos messages into a libpcap (Ethernet/IPv4/UDP:88) capture. */
export function buildKerberosPcap(packets: KrbPacket[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const global = new Uint8Array(24);
  const dv = new DataView(global.buffer);
  dv.setUint32(0, 0xa1b2c3d4, false); // magic, big-endian microseconds
  dv.setUint16(4, 2, false);
  dv.setUint16(6, 4, false);
  dv.setUint32(16, 0x40000, false); // snaplen
  dv.setUint32(20, 1, false); // LINKTYPE_ETHERNET
  parts.push(global);

  let t = 1700000000;
  for (const p of packets) {
    const frame = ethernet(
      p.toServer
        ? udpIp('10.0.0.5', '10.0.0.1', 51000, 88, p.der)
        : udpIp('10.0.0.1', '10.0.0.5', 88, 51000, p.der),
    );
    const ts = p.time ?? t++;
    const rec = new Uint8Array(16);
    const rv = new DataView(rec.buffer);
    rv.setUint32(0, Math.floor(ts), false);
    rv.setUint32(4, 0, false);
    rv.setUint32(8, frame.length, false);
    rv.setUint32(12, frame.length, false);
    parts.push(rec, frame);
  }
  return concatBytes(...parts);
}
