// Minimal DER (TLV) parser, shared by the X.509 / PEM key readers.
import { bytesToLong } from '../crypto/_bigint';

export interface Asn1Node {
  tag: number;
  cls: number;
  constructed: boolean;
  headerLen: number;
  length: number;
  start: number;
  end: number;
  content: Uint8Array;
  children: Asn1Node[];
}

const MAX_DEPTH = 32;

function parseAt(bytes: Uint8Array, offset: number, limit: number, depth: number): Asn1Node {
  if (depth > MAX_DEPTH) throw new Error('DER: nesting too deep');
  if (offset < 0 || offset >= limit) throw new Error(`DER: truncated, no tag at offset ${offset}`);
  const first = bytes[offset] ?? 0;
  const cls = first >> 6;
  const constructed = (first & 0x20) !== 0;
  let tag = first & 0x1f;
  let pos = offset + 1;
  if (tag === 0x1f) {
    tag = 0;
    for (;;) {
      if (pos >= limit) throw new Error(`DER: truncated high tag number at offset ${offset}`);
      const b = bytes[pos++] ?? 0;
      tag = tag * 128 + (b & 0x7f);
      if (tag > 0xffffff) throw new Error('DER: tag number too large');
      if ((b & 0x80) === 0) break;
    }
  }
  if (pos >= limit) throw new Error(`DER: truncated, no length at offset ${pos}`);
  const lb = bytes[pos++] ?? 0;
  let length: number;
  if (lb < 0x80) {
    length = lb;
  } else if (lb === 0x80) {
    throw new Error(`DER: indefinite length not allowed (offset ${offset})`);
  } else {
    const n = lb & 0x7f;
    if (n > 4) throw new Error(`DER: length field too large (${n} bytes) at offset ${offset}`);
    if (pos + n > limit) throw new Error(`DER: truncated length at offset ${offset}`);
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + (bytes[pos++] ?? 0);
  }
  const end = pos + length;
  if (end > limit) {
    throw new Error(`DER: content overruns data (need ${end}, have ${limit}) at offset ${offset}`);
  }
  const children: Asn1Node[] = [];
  if (constructed) {
    let p = pos;
    while (p < end) {
      const child = parseAt(bytes, p, end, depth + 1);
      children.push(child);
      p = child.end;
    }
  }
  return {
    tag,
    cls,
    constructed,
    headerLen: pos - offset,
    length,
    start: offset,
    end,
    content: bytes.subarray(pos, end),
    children,
  };
}

/** Parse ONE TLV at `offset` (default 0); constructed nodes are parsed recursively. */
export function parseDer(bytes: Uint8Array, offset = 0): Asn1Node {
  return parseAt(bytes, offset, bytes.length, 0);
}

/** Unsigned big-endian INTEGER (the leading sign 0x00 octet is dropped). */
export function derInteger(node: Asn1Node): bigint {
  if (node.cls !== 0 || node.tag !== 0x02) throw new Error('DER: INTEGER expected');
  if (node.content.length === 0) throw new Error('DER: empty INTEGER');
  let c = node.content;
  if (c.length > 1 && c[0] === 0) c = c.subarray(1);
  return bytesToLong(c);
}

/** Decode a DER OBJECT IDENTIFIER body to dotted form. */
export function oidToString(content: Uint8Array): string {
  if (content.length === 0) throw new Error('DER: empty OID');
  const arcs: bigint[] = [];
  let cur = 0n;
  let open = false;
  for (const b of content) {
    cur = (cur << 7n) | BigInt(b & 0x7f);
    open = (b & 0x80) !== 0;
    if (!open) {
      arcs.push(cur);
      cur = 0n;
    }
  }
  if (open) throw new Error('DER: truncated OID');
  const f = arcs[0] ?? 0n;
  const parts: string[] = [];
  if (f < 40n) parts.push('0', f.toString());
  else if (f < 80n) parts.push('1', (f - 40n).toString());
  else parts.push('2', (f - 80n).toString());
  for (let i = 1; i < arcs.length; i++) parts.push((arcs[i] ?? 0n).toString());
  return parts.join('.');
}

/** Child `i` of a constructed node, or a clear error when absent. */
export function childAt(node: Asn1Node, i: number): Asn1Node {
  const c = node.children[i];
  if (!c) throw new Error(`DER: missing child #${i} (tag ${node.tag} has ${node.children.length})`);
  return c;
}
