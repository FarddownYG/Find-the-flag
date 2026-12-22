/**
 * Pull crackable Kerberos material out of a capture and format it for hashcat / John.
 *
 * Three cases, all AS/TGS exchanges on port 88:
 *   - AS-REQ pre-auth timestamp  → krb5pa   (the classic "crack the password offline" case)
 *   - AS-REP encrypted part      → krb5asrep (AS-REP roasting, when pre-auth is not required)
 *   - TGS-REP ticket part        → krb5tgs  (Kerberoasting a service account)
 *
 * The hashcat string formats and mode numbers are anchored on hashcat's own example hashes
 * (modes 7500 / 19800 / 19900 for krb5pa) and the documented krb5tgs / krb5asrep templates.
 * The extractor never cracks here — it produces the exact `-m <mode>` string and the command to
 * run on a GPU. Cracking a weak password in the browser is a separate, optional step.
 */
import { indexOfBytes, toHex, u32be } from '../../lib/bytes';
import {
  decodeEncryptedData,
  decodeKdcRep,
  decodeKdcReq,
  kerberosApp,
  KRB_AP,
  PA_ENC_TIMESTAMP,
} from './_krb5-asn1';
import type { Decoded } from './_pcap-decode';
import { buildStreams, type Stream } from './_pcap-streams';

export type KrbKind = 'krb5pa' | 'krb5asrep' | 'krb5tgs';

export interface KrbFinding {
  kind: KrbKind;
  etype: number;
  /** hashcat mode number, e.g. 19900. */
  mode: number;
  /** John the Ripper format name, e.g. "krb5pa-sha1". */
  john: string;
  /** Client (or service) principal, for the hash and the trace. */
  user: string;
  realm: string;
  /** Service principal name for TGS (Kerberoasting), else "". */
  spn: string;
  /** The ready-to-crack hashcat string. */
  hash: string;
  /** The same hash in John's own syntax (equal to `hash` when they agree). */
  johnHash: string;
  /** 1-based packet number it came from, and its capture time (seconds). */
  packet: number;
  time: number;
  /** The raw encrypted blob, kept for the optional in-browser crack. */
  cipher: Uint8Array;
}

/** etype → hashcat mode, per hashcat's current Kerberos coverage. */
const MODE: Record<KrbKind, Record<number, number>> = {
  krb5pa: { 23: 7500, 17: 19800, 18: 19900 },
  krb5tgs: { 23: 13100, 17: 19600, 18: 19700 },
  krb5asrep: { 23: 18200, 17: 32100, 18: 32200 },
};

const JOHN: Record<KrbKind, (etype: number) => string> = {
  krb5pa: (e) => (e === 23 ? 'krb5pa-md5' : 'krb5pa-sha1'),
  krb5tgs: (e) => (e === 23 ? 'krb5tgs' : 'krb5tgs-sha1'),
  krb5asrep: () => 'krb5asrep',
};

export const ETYPE_NAME: Record<number, string> = {
  23: 'RC4-HMAC',
  17: 'AES128-CTS-HMAC-SHA1-96',
  18: 'AES256-CTS-HMAC-SHA1-96',
};

/** etypes we can format a hash for. */
export const SUPPORTED_ETYPES = [23, 17, 18];

/**
 * Split a TGS/AS-REP EncryptedData cipher into the (checksum, edata) halves hashcat expects.
 * RC4 (etype 23): checksum is the first 16 bytes. AES (17/18): the HMAC-SHA1-96 checksum is the
 * trailing 12 bytes.
 */
function splitChecksum(etype: number, cipher: Uint8Array): { checksum: string; edata: string } {
  if (etype === 23) {
    return { checksum: toHex(cipher.subarray(0, 16)), edata: toHex(cipher.subarray(16)) };
  }
  const cut = cipher.length - 12;
  return { checksum: toHex(cipher.subarray(cut)), edata: toHex(cipher.subarray(0, cut)) };
}

function krb5paString(user: string, realm: string, etype: number, cipher: Uint8Array): string {
  // RC4 keeps hashcat's empty salt field ($$) and puts the checksum LAST: on the wire it comes
  // first (hashcat module_07500: <enc timestamp><checksum>). AES is copied as it was sent.
  return etype === 23
    ? `$krb5pa$23$${user}$${realm}$$${toHex(cipher.subarray(16))}${toHex(cipher.subarray(0, 16))}`
    : `$krb5pa$${etype}$${user}$${realm}$${toHex(cipher)}`;
}

/**
 * The same hash as John reads it. John wants an (empty) salt field in an AES krb5pa, and
 * `salt$edata$checksum` for an AES krb5asrep; everything else it shares with hashcat.
 */
function johnString(f: {
  kind: KrbKind;
  etype: number;
  user: string;
  realm: string;
  cipher: Uint8Array;
  hash: string;
}): string {
  if (f.etype === 23 || f.kind === 'krb5tgs') return f.hash;
  if (f.kind === 'krb5pa') return `$krb5pa$${f.etype}$${f.user}$${f.realm}$$${toHex(f.cipher)}`;
  const { checksum, edata } = splitChecksum(f.etype, f.cipher);
  return `$krb5asrep$${f.etype}$${f.realm.toUpperCase()}${f.user}$${edata}$${checksum}`;
}

function krb5tgsString(
  user: string,
  realm: string,
  spn: string,
  etype: number,
  cipher: Uint8Array,
): string {
  const { checksum, edata } = splitChecksum(etype, cipher);
  // RC4 wraps user$realm$spn; AES wraps only the SPN.
  return etype === 23
    ? `$krb5tgs$23$*${user}$${realm}$${spn}*$${checksum}$${edata}`
    : `$krb5tgs$${etype}$${user}$${realm}$*${spn}*$${checksum}$${edata}`;
}

function krb5asrepString(user: string, realm: string, etype: number, cipher: Uint8Array): string {
  const { checksum, edata } = splitChecksum(etype, cipher);
  // RC4 joins user@realm with a ':' before the checksum; AES uses '$' fields.
  return etype === 23
    ? `$krb5asrep$23$${user}@${realm}:${checksum}$${edata}`
    : `$krb5asrep$${etype}$${user}$${realm}$${checksum}$${edata}`;
}

interface KrbMessage {
  der: Uint8Array;
  packet: number;
  time: number;
}

/**
 * Length-prefixed Kerberos messages of the reassembled TCP streams: a ticket with its PAC is
 * usually larger than one segment, so reading packet by packet would miss it.
 */
function streamMessages(pkts: Decoded[], streams: Stream[]): KrbMessage[] {
  const out: KrbMessage[] = [];
  for (const s of streams) {
    if (s.transport !== 'TCP' || (s.serverPort !== 88 && s.clientPort !== 88)) continue;
    for (const data of [s.c2s, s.s2c]) {
      for (let o = 0; o + 4 < data.length;) {
        const len = u32be(data, o);
        const der = data.subarray(o + 4, o + 4 + len);
        if (der.length < len || kerberosApp(der) === null) break;
        const head = data.subarray(o, o + 24);
        const p = pkts.find((x) => x.stream === s.index && indexOfBytes(x.payload, head) >= 0);
        out.push({ der, packet: p?.no ?? s.firstPkt, time: p?.time ?? s.firstTime });
        o += 4 + len;
      }
    }
  }
  return out;
}

/** Collect candidate Kerberos DER messages on port 88, in capture order. */
function kerberosMessages(pkts: Decoded[], streams: Stream[]): KrbMessage[] {
  const out = streamMessages(pkts, streams);
  for (const p of pkts) {
    if (p.bad || !p.transport || p.transport === 'icmp') continue;
    if (p.sport !== 88 && p.dport !== 88) continue;
    if (p.payload.length < 2) continue;
    let der = p.payload;
    if (p.transport === 'tcp') {
      // Kerberos over TCP prefixes each message with a 4-byte big-endian length.
      if (der.length >= 4 && u32be(der, 0) === der.length - 4) der = der.subarray(4);
    }
    if (kerberosApp(der) !== null) out.push({ der, packet: p.no, time: p.time });
  }
  return out.sort((a, b) => a.packet - b.packet);
}

function finding(
  kind: KrbKind,
  etype: number,
  user: string,
  realm: string,
  spn: string,
  cipher: Uint8Array,
  hash: string,
  packet: number,
  time: number,
): KrbFinding | null {
  const mode = MODE[kind][etype];
  if (mode === undefined) return null;
  return {
    kind,
    etype,
    mode,
    john: JOHN[kind](etype),
    user,
    realm,
    spn,
    hash,
    johnHash: johnString({ kind, etype, user, realm, cipher, hash }),
    packet,
    time,
    cipher,
  };
}

/** Extract every crackable Kerberos hash from a decoded capture's packets and streams. */
export function extractKerberos(
  pkts: Decoded[],
  streams: Stream[] = buildStreams(pkts),
): KrbFinding[] {
  const out: KrbFinding[] = [];
  const seen = new Set<string>();
  const push = (f: KrbFinding | null) => {
    if (f && !seen.has(f.hash)) {
      seen.add(f.hash);
      out.push(f);
    }
  };

  for (const { der, packet, time } of kerberosMessages(pkts, streams)) {
    const app = kerberosApp(der);
    try {
      if (app === KRB_AP.AS_REQ || app === KRB_AP.TGS_REQ) {
        const req = decodeKdcReq(der, app);
        const pa = req.padata.find((p) => p.type === PA_ENC_TIMESTAMP);
        if (!pa) continue; // an AS-REQ with no pre-auth timestamp carries nothing to crack
        const enc = decodeEncryptedData(pa.value);
        const user = req.cname.join('/');
        push(
          finding(
            'krb5pa',
            enc.etype,
            user,
            req.realm,
            '',
            enc.cipher,
            krb5paString(user, req.realm, enc.etype, enc.cipher),
            packet,
            time,
          ),
        );
      } else if (app === KRB_AP.AS_REP) {
        const rep = decodeKdcRep(der, app);
        if (rep.encPart) {
          const user = rep.cname.join('/');
          const realm = rep.crealm;
          push(
            finding(
              'krb5asrep',
              rep.encPart.etype,
              user,
              realm,
              '',
              rep.encPart.cipher,
              krb5asrepString(user, realm, rep.encPart.etype, rep.encPart.cipher),
              packet,
              time,
            ),
          );
        }
      } else if (app === KRB_AP.TGS_REP) {
        const rep = decodeKdcRep(der, app);
        if (rep.ticketEnc) {
          const user = rep.cname.join('/') || rep.ticketSname.join('/');
          const spn = rep.ticketSname.join('/');
          push(
            finding(
              'krb5tgs',
              rep.ticketEnc.etype,
              user,
              rep.ticketRealm || rep.crealm,
              spn,
              rep.ticketEnc.cipher,
              krb5tgsString(
                user,
                rep.ticketRealm || rep.crealm,
                spn,
                rep.ticketEnc.etype,
                rep.ticketEnc.cipher,
              ),
              packet,
              time,
            ),
          );
        }
      }
    } catch {
      // A packet on port 88 that is not the Kerberos message we expected: skip it.
    }
  }
  return out;
}
