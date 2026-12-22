/**
 * Frame analyzer input: a capture file (pcap / pcapng), hex dumps with masked bytes ("??"), or a
 * field-by-field listing ("Destination MAC: 02:00:00:00:00:02", "Next Header: ??", one field per
 * line, values in hex, IPv4/IPv6/MAC written the usual way). Everything ends up as frames whose
 * unknown bytes are marked.
 */
import { ToolError } from '../../core/errors';
import { toolT } from '../../i18n/tool-text';
import { utf8Decode } from '../../lib/bytes';
import type { Frame, Link } from './_frame-model';
import { MASKED, MAX_PACKETS, parseMaskedPackets, type MaskedPacket } from './_packet-dump';
import { looksLikeCapture, readCapture } from './_pcap-read';

const T = toolT('frame-analyzer');

export type StartMode = 'auto' | 'ethernet' | 'ip';

export interface Parsed {
  frames: Frame[];
  source: 'pcap' | 'hex' | 'fields';
  /** Notes about the input (frames skipped...). */
  notes: string[];
}

/** "Label: value" or "Label = value"; the label holds a letter that is not a hex digit. */
const FIELD_LINE = /^\s*([^:=]*[g-zG-Z][^:=]*?)\s*(?::\s+|:$|=)\s*(.*)$/;

function bytesOfValue(raw: string, label: string): number[] {
  const v = raw
    .replace(/\s*(?:#|\/\/).*$/, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
  if (!v) throw new ToolError(T('error.fieldEmpty', { label }));
  // IPv4, dotted.
  if (/^(?:\d{1,3}|\?\?)(?:\.(?:\d{1,3}|\?\?)){3}$/.test(v)) {
    return v.split('.').map((p) => {
      if (p === '??') return MASKED;
      const n = parseInt(p, 10);
      if (n > 255) throw new ToolError(T('error.fieldValue', { label, value: v }));
      return n;
    });
  }
  // MAC: six pairs.
  if (/^(?:[0-9a-f?]{2}[:-]){5}[0-9a-f?]{2}$/i.test(v)) return hexPairs(v.replace(/[:-]/g, ''));
  // IPv6.
  if (/^[0-9a-f?:]+$/i.test(v) && (v.includes('::') || (v.match(/:/g) ?? []).length === 7))
    return ipv6Bytes(v, label);
  const clean = v.replace(/^0x/i, '').replace(/[\s_]/g, '');
  if (!/^[0-9a-f?]+$/i.test(clean)) throw new ToolError(T('error.fieldValue', { label, value: v }));
  if (clean.length % 2) throw new ToolError(T('error.fieldOdd', { label, value: v }));
  return hexPairs(clean);
}

function hexPairs(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 2) {
    const p = s.substr(i, 2);
    out.push(p.includes('?') ? MASKED : parseInt(p, 16));
  }
  return out;
}

function ipv6Bytes(v: string, label: string): number[] {
  const halves = v.split('::');
  if (halves.length > 2) throw new ToolError(T('error.fieldValue', { label, value: v }));
  const groups = (s: string) => (s ? s.split(':') : []);
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || head.length + tail.length + fill !== 8)
    throw new ToolError(T('error.fieldValue', { label, value: v }));
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f?]{1,4}$/i.test(g))
      throw new ToolError(T('error.fieldValue', { label, value: v }));
    out.push(...hexPairs(g.padStart(4, '0')));
  }
  return out;
}

/** A block of "label: value" lines -> one packet; null when the block is not that shape. */
function fieldBlock(lines: string[]): MaskedPacket | null {
  // tcpdump -X offsets ("0x0010:") are not labels.
  const matches = lines.map((l) => {
    const m = FIELD_LINE.exec(l);
    return m && !/^0x[0-9a-f]+$/i.test(m[1]!.trim()) ? m : null;
  });
  const hits = matches.filter((m) => m && m[2]!.trim() !== '').length;
  if (hits < 2 || hits < lines.length * 0.6) return null;
  const out: number[] = [];
  lines.forEach((l, i) => {
    const m = matches[i];
    if (!m || m[2]!.trim() === '') return; // a heading such as "Frame 1:"
    out.push(...bytesOfValue(m[2]!, m[1]!.trim()));
  });
  return {
    bytes: Uint8Array.from(out, (v) => (v === MASKED ? 0 : v)),
    known: Uint8Array.from(out, (v) => (v === MASKED ? 0 : 1)),
  };
}

function textPackets(text: string): { packets: MaskedPacket[]; fields: boolean } {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((b) => b.split('\n').filter((l) => l.trim() !== ''))
    .filter((ls) => ls.length > 0);
  const viaFields = blocks.map(fieldBlock);
  if (blocks.length && viaFields.every((p) => p !== null)) {
    if (viaFields.length > MAX_PACKETS)
      throw new ToolError(T('error.tooMany', { max: MAX_PACKETS }));
    return { packets: viaFields as MaskedPacket[], fields: true };
  }
  return { packets: parseMaskedPackets(text), fields: false };
}

/** Raw IP when the first byte and the length field say so; otherwise Ethernet. */
function guessLink(p: MaskedPacket): Link {
  const b = p.bytes;
  const k = p.known;
  if (!k[0] || b.length < 20) return 'ethernet';
  if (b[0]! >= 0x45 && b[0]! <= 0x4f && k[2] && k[3] && ((b[2]! << 8) | b[3]!) === b.length)
    return 'ip';
  if (
    b[0]! >> 4 === 6 &&
    b.length >= 40 &&
    k[4] &&
    k[5] &&
    ((b[4]! << 8) | b[5]!) + 40 === b.length
  )
    return 'ip';
  return 'ethernet';
}

const LINKS: Record<number, Link> = {
  1: 'ethernet',
  12: 'ip',
  14: 'ip',
  101: 'ip',
  113: 'sll',
  228: 'ip',
  229: 'ip',
};

/**
 * Link headers the frame model does not draw: BSD loopback (4 bytes) and Linux cooked v2 (20 bytes,
 * what `tcpdump -i any` writes today). The IP packet behind them is analysed on its own.
 */
function innerIp(link: number, data: Uint8Array): Uint8Array | null {
  const at = link === 276 ? 20 : link === 0 || link === 108 ? 4 : -1;
  if (at < 0 || data.length <= at) return null;
  const v = data[at]! >> 4;
  return v === 4 || v === 6 ? data.subarray(at) : null;
}

export function parseInput(bytes: Uint8Array, start: StartMode, maxFrames = MAX_PACKETS): Parsed {
  if (looksLikeCapture(bytes)) {
    const cap = readCapture(bytes);
    const notes: string[] = [];
    const frames: Frame[] = [];
    let skipped = 0;
    for (const p of cap.packets) {
      const inner = innerIp(p.link, p.data);
      const link = inner ? 'ip' : LINKS[p.link];
      const data = inner ?? p.data;
      if (!link) {
        skipped++;
        continue;
      }
      if (frames.length >= maxFrames) {
        notes.push(T('note.capped', { max: maxFrames, total: cap.packets.length }));
        break;
      }
      frames.push({
        no: p.no,
        bytes: Uint8Array.from(data),
        known: new Uint8Array(data.length).fill(1),
        masked: new Uint8Array(data.length),
        link,
        time: p.time,
      });
    }
    if (skipped) notes.push(T('note.skippedLink', { n: skipped }));
    if (!frames.length) throw new ToolError(T('error.noFrames'));
    return { frames, source: 'pcap', notes };
  }
  const text = utf8Decode(bytes);
  if (!text.trim()) throw new ToolError(T('error.empty'));
  const { packets, fields } = textPackets(text);
  const frames = packets.map((p, i) => ({
    no: i + 1,
    bytes: p.bytes,
    known: p.known,
    masked: p.known.map((v) => (v ? 0 : 1)),
    link: start === 'auto' ? guessLink(p) : start,
  }));
  return { frames, source: fields ? 'fields' : 'hex', notes: [] };
}
