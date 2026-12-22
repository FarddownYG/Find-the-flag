/**
 * Minimal DER reader and the slice of RFC 4120 (Kerberos 5) ASN.1 needed to pull crackable
 * material out of a capture: AS-REQ pre-authentication timestamps, AS-REP and TGS-REP encrypted
 * parts. It is deliberately small — it decodes only the fields the extractor reads and refuses
 * anything malformed, so it is safe to point at arbitrary packet bytes.
 *
 * Not a general ASN.1 library: no real/bitstring/float support, high tag numbers only where
 * Kerberos uses them, length capped to the buffer.
 */
import { isValidUtf8, latin1Decode, utf8Decode } from '../../lib/bytes';

export const KRB_AP = { AS_REQ: 10, AS_REP: 11, TGS_REQ: 12, TGS_REP: 13, KRB_ERROR: 30 } as const;
/** padata-type for the encrypted pre-authentication timestamp (RFC 4120 §5.2.7.2). */
export const PA_ENC_TIMESTAMP = 2;

/** ASN.1 classes. */
const UNIVERSAL = 0;
const APPLICATION = 1;
const CONTEXT = 2;

/** A decoded tag-length-value. `content` is a view into the original buffer (no copy). */
export interface Tlv {
  cls: number;
  constructed: boolean;
  tag: number;
  content: Uint8Array;
  /** Offset in the parent buffer just past this TLV. */
  end: number;
}

export class DerError extends Error {
  override name = 'DerError';
}

/** Read one TLV starting at `pos`. Throws DerError on truncation or an unsupported encoding. */
export function readTlv(b: Uint8Array, pos: number): Tlv {
  if (pos >= b.length) throw new DerError('tlv past end');
  const id = b[pos]!;
  const cls = id >> 6;
  const constructed = (id & 0x20) !== 0;
  let tag = id & 0x1f;
  let i = pos + 1;
  if (tag === 0x1f) {
    // High tag number: base-128, big-endian, until a byte without the continuation bit.
    tag = 0;
    for (let n = 0; ; n++) {
      if (i >= b.length || n > 3) throw new DerError('bad high tag');
      const o = b[i++]!;
      tag = (tag << 7) | (o & 0x7f);
      if ((o & 0x80) === 0) break;
    }
  }
  if (i >= b.length) throw new DerError('no length');
  let len = b[i++]!;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new DerError('bad length form');
    if (i + n > b.length) throw new DerError('length past end');
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[i++]!;
  }
  const start = i;
  const end = start + len;
  if (end > b.length) throw new DerError('content past end');
  return { cls, constructed, tag, content: b.subarray(start, end), end };
}

/** Read an unsigned/positive INTEGER as a JS number (Kerberos ids and etypes are small). */
export function readInt(b: Uint8Array): number {
  if (b.length === 0) throw new DerError('empty integer');
  let v = 0;
  for (const byte of b) v = v * 256 + byte;
  return v;
}

/** The TLVs directly inside a constructed value. */
export function children(content: Uint8Array): Tlv[] {
  const out: Tlv[] = [];
  let pos = 0;
  while (pos < content.length) {
    const t = readTlv(content, pos);
    out.push(t);
    pos = t.end;
  }
  return out;
}

/** The content of the context-tag-`n` child of a SEQUENCE, or null when absent. */
function ctx(seq: Tlv[], n: number): Uint8Array | null {
  const found = seq.find((t) => t.cls === CONTEXT && t.tag === n);
  return found ? found.content : null;
}

/** Unwrap a Kerberos [APPLICATION n] wrapper and return its inner SEQUENCE children. */
export function unwrapApp(b: Uint8Array, app: number): Tlv[] {
  const outer = readTlv(b, 0);
  if (outer.cls !== APPLICATION || outer.tag !== app) throw new DerError('not the expected app');
  const inner = readTlv(outer.content, 0);
  if (!(inner.cls === UNIVERSAL && inner.tag === 0x10)) throw new DerError('app body not sequence');
  return children(inner.content);
}

export interface EncryptedData {
  etype: number;
  kvno: number | null;
  cipher: Uint8Array;
}

/** Decode EncryptedData ::= SEQUENCE { etype [0], kvno [1] OPTIONAL, cipher [2] }. */
export function decodeEncryptedData(content: Uint8Array): EncryptedData {
  const seq = children(readTlv(content, 0).content);
  const etypeC = ctx(seq, 0);
  const cipherC = ctx(seq, 2);
  if (!etypeC || !cipherC) throw new DerError('EncryptedData missing fields');
  const kvnoC = ctx(seq, 1);
  return {
    etype: readInt(readTlv(etypeC, 0).content),
    kvno: kvnoC ? readInt(readTlv(kvnoC, 0).content) : null,
    cipher: readTlv(cipherC, 0).content.slice(),
  };
}

/** KerberosString text: Windows and MIT both send UTF-8 for non-ASCII names. */
const krbText = (b: Uint8Array): string => (isValidUtf8(b) ? utf8Decode(b) : latin1Decode(b));

/** PrincipalName ::= SEQUENCE { name-type [0], name-string [1] SEQUENCE OF GeneralString }. */
export function decodePrincipalName(content: Uint8Array): string[] {
  const seq = children(readTlv(content, 0).content);
  const nameStr = ctx(seq, 1);
  if (!nameStr) return [];
  return children(readTlv(nameStr, 0).content).map((t) => krbText(t.content));
}

/** A GeneralString / KerberosString value (realm etc.). */
export function decodeKerberosString(content: Uint8Array): string {
  return krbText(readTlv(content, 0).content);
}

export interface KdcReq {
  msgType: number;
  padata: { type: number; value: Uint8Array }[];
  cname: string[];
  realm: string;
  etypes: number[];
}

/** Decode an AS-REQ or TGS-REQ (KDC-REQ). */
export function decodeKdcReq(b: Uint8Array, app: number): KdcReq {
  const seq = unwrapApp(b, app);
  const msgTypeC = ctx(seq, 2);
  const bodyC = ctx(seq, 4);
  if (!msgTypeC || !bodyC) throw new DerError('KDC-REQ missing msg-type/body');
  const msgType = readInt(readTlv(msgTypeC, 0).content);

  const padata: { type: number; value: Uint8Array }[] = [];
  const padataC = ctx(seq, 3);
  if (padataC) {
    const list = children(readTlv(padataC, 0).content); // SEQUENCE OF PA-DATA
    for (const pd of list) {
      const inner = children(pd.content);
      const typeC = ctx(inner, 1);
      const valueC = ctx(inner, 2);
      if (typeC && valueC)
        padata.push({
          type: readInt(readTlv(typeC, 0).content),
          value: readTlv(valueC, 0).content.slice(),
        });
    }
  }

  const body = children(readTlv(bodyC, 0).content);
  const cnameC = ctx(body, 1);
  const realmC = ctx(body, 2);
  const etypeC = ctx(body, 8);
  const etypes = etypeC ? children(readTlv(etypeC, 0).content).map((t) => readInt(t.content)) : [];
  return {
    msgType,
    padata,
    cname: cnameC ? decodePrincipalName(cnameC) : [],
    realm: realmC ? decodeKerberosString(realmC) : '',
    etypes,
  };
}

export interface KdcRep {
  msgType: number;
  crealm: string;
  cname: string[];
  /** The ticket's encrypted part (service key) — Kerberoasting target. */
  ticketEnc: EncryptedData | null;
  ticketSname: string[];
  ticketRealm: string;
  /** The reply's encrypted part (client key) — AS-REP roasting target. */
  encPart: EncryptedData | null;
}

/** Decode an AS-REP or TGS-REP (KDC-REP), including the inner ticket. */
export function decodeKdcRep(b: Uint8Array, app: number): KdcRep {
  const seq = unwrapApp(b, app);
  const msgTypeC = ctx(seq, 1);
  const crealmC = ctx(seq, 3);
  const cnameC = ctx(seq, 4);
  const ticketC = ctx(seq, 5);
  const encPartC = ctx(seq, 6);

  let ticketEnc: EncryptedData | null = null;
  let ticketSname: string[] = [];
  let ticketRealm = '';
  if (ticketC) {
    // Ticket ::= [APPLICATION 1] SEQUENCE { tkt-vno [0], realm [1], sname [2], enc-part [3] }.
    const tapp = readTlv(ticketC, 0);
    const tseq = children(readTlv(tapp.content, 0).content);
    const trealm = ctx(tseq, 1);
    const tsname = ctx(tseq, 2);
    const tenc = ctx(tseq, 3);
    if (trealm) ticketRealm = decodeKerberosString(trealm);
    if (tsname) ticketSname = decodePrincipalName(tsname);
    if (tenc) ticketEnc = decodeEncryptedData(tenc);
  }

  return {
    msgType: msgTypeC ? readInt(readTlv(msgTypeC, 0).content) : 0,
    crealm: crealmC ? decodeKerberosString(crealmC) : '',
    cname: cnameC ? decodePrincipalName(cnameC) : [],
    ticketEnc,
    ticketSname,
    ticketRealm,
    encPart: encPartC ? decodeEncryptedData(encPartC) : null,
  };
}

/** The [APPLICATION n] tag number at the front of a Kerberos message, or null if not one. */
export function kerberosApp(b: Uint8Array): number | null {
  if (b.length < 2) return null;
  const id = b[0]!;
  if (id >> 6 !== APPLICATION || (id & 0x20) === 0) return null;
  const tag = id & 0x1f;
  if (tag === 0x1f) return null; // Kerberos message tags are all < 31
  return tag;
}
