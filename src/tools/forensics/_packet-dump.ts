/**
 * Text packet dumps -> bytes. Accepts bare hex (any separators, 0x / \x per byte) and the usual
 * dump layouts with offsets: Wireshark "Copy as Hex Dump", hexdump -C, xxd, od -Ax -tx1, tcpdump -X.
 * With offsets, every line but the last of a packet contributes exactly (next offset - offset)
 * bytes, so the ASCII column is never read as hex.
 */
import { ToolError } from '../../core/errors';
import { toolT } from '../../i18n/tool-text';

const T = toolT('packet-decode');

export const MAX_INPUT_CHARS = 1_000_000;
export const MAX_PACKETS = 100;

/** Largest offset "*" rows are written out for: the size of an IP packet. */
const MAX_FRAME = 0x10000;

/** The line tcpdump -X prints above each packet ("12:00:00.000000 IP 10.0.0.1.1 > ..."). */
const TCPDUMP_LINE = /^\s*(?:\d{4}-\d\d-\d\d )?\d\d:\d\d:\d\d\.\d+ .*$|^\s+\S+ > \S+: .*$/;

const HEX_TOKEN = /^(?:[0-9a-fA-F?]{2})+$/;

/** A masked byte ("??" in the dump): a value the challenge hides. */
export const MASKED = -1;

interface Token {
  text: string;
  col: number;
}

interface OffsetLine {
  offset: number;
  digits: number;
  colon: boolean;
  /** Spaces between the offset and the next token. */
  gap: number;
  tokens: Token[];
  hasBar: boolean;
}

function splitOffset(line: string): OffsetLine | null {
  const m = /^\s*(?:0x)?([0-9a-fA-F]{4,8})(:?)(?=\s|$)/.exec(line);
  if (!m) return null;
  const rest = line.slice(m[0].length);
  const tokens: Token[] = [];
  const re = /\S+/g;
  let tm: RegExpExecArray | null;
  while ((tm = re.exec(rest)) !== null) tokens.push({ text: tm[0], col: m[0].length + tm.index });
  return {
    offset: parseInt(m[1]!, 16),
    digits: m[1]!.length,
    colon: m[2] === ':',
    gap: rest.length - rest.trimStart().length,
    tokens,
    hasBar: rest.includes('|'),
  };
}

function tokenBytes(tok: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < tok.length; i += 2) {
    const pair = tok.substr(i, 2);
    out.push(pair.includes('?') ? MASKED : parseInt(pair, 16));
  }
  return out;
}

/**
 * Bytes from a line's hex tokens: stops at the first non-hex token or "|", at `limit` bytes, at
 * `endCol` (start of the ASCII column, when known) and at a gap of 3+ spaces if `useGap`.
 */
function takeBytes(
  tokens: Token[],
  limit: number,
  endCol: number | null,
  useGap: boolean,
): { bytes: number[]; endCol: number } {
  const bytes: number[] = [];
  let end = 0;
  let prevEnd = -1;
  for (const tk of tokens) {
    if (tk.text.startsWith('|') || !HEX_TOKEN.test(tk.text)) break;
    if (endCol !== null && tk.col >= endCol) break;
    if (useGap && prevEnd >= 0 && tk.col - prevEnd >= 3) break;
    for (const v of tokenBytes(tk.text)) {
      if (bytes.length >= limit) break;
      bytes.push(v);
    }
    end = tk.col + tk.text.length;
    prevEnd = end;
    if (bytes.length >= limit) break;
  }
  return { bytes, endCol: end };
}

/** One packet of offset-dump lines (offsets already known to be increasing). */
function packetFromLines(lines: OffsetLine[]): number[] | null {
  const out: number[] = [];
  let hexEnd: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]!;
    const next = lines[i + 1];
    if (next) {
      const want = next.offset - ln.offset;
      const got = takeBytes(ln.tokens, want, null, false);
      if (got.bytes.length < want) return null;
      if (hexEnd === null) hexEnd = got.endCol;
      out.push(...got.bytes);
    } else if (hexEnd !== null) {
      out.push(...takeBytes(ln.tokens, 64, hexEnd, false).bytes);
    } else {
      // A lone line: no column to compare with. Cap at 16 bytes (32 if clearly wider).
      const all = takeBytes(ln.tokens, 4096, null, true).bytes;
      const cap = all.length >= 32 ? 32 : 16;
      out.push(...all.slice(0, cap));
    }
  }
  return out;
}

function plainBlock(block: string): number[] {
  const clean = block.replace(/0x|\\x|[\s:,;-]/gi, '');
  const bad = /[^0-9a-f?]/i.exec(clean);
  if (bad) throw new ToolError(T('error.badChar', { char: bad[0] }));
  if (clean.length % 2) throw new ToolError(T('error.oddHex', { count: clean.length }));
  return tokenBytes(clean);
}

/** Is this block a dump with offsets? Returns the packets if so. */
function offsetBlock(lines: string[]): number[][] | null {
  const parsed: OffsetLine[] = [];
  let squeezed = false;
  for (const l of lines) {
    const last = parsed[parsed.length - 1];
    if (l.trim() === '*' && last) {
      squeezed = true;
      continue;
    }
    const p = splitOffset(l);
    if (!p) return null;
    // hexdump and od print "*" in place of rows equal to the one above: write them out again.
    if (squeezed && last && p.offset <= MAX_FRAME)
      for (let o = last.offset + 16; o < p.offset; o += 16) parsed.push({ ...last, offset: o });
    squeezed = false;
    parsed.push(p);
  }
  if (parsed[0]!.offset !== 0) return null;
  const groups: OffsetLine[][] = [];
  let prev = -1;
  for (const p of parsed) {
    if (p.offset <= prev || groups.length === 0) groups.push([]);
    groups[groups.length - 1]!.push(p);
    prev = p.offset;
  }
  const packets: number[][] = [];
  for (const g of groups) {
    if (g.length === 1) {
      const only = g[0]!;
      const plausible =
        only.colon || only.hasBar || only.gap >= 2 || only.digits >= 6 || only.tokens.length === 0;
      if (!plausible) return null;
      // An od "end offset" line carries no data.
      if (only.tokens.length === 0 && groups.length > 1) continue;
    }
    // An od end marker (offset only) closes the packet: drop it before cutting by offsets.
    const lastLn = g[g.length - 1]!;
    const body = g.length > 1 && lastLn.tokens.length === 0 ? g.slice(0, -1) : g;
    const hasEnd = body.length !== g.length;
    const pkt = hasEnd ? packetFromEndMarked(g) : packetFromLines(body);
    if (!pkt) return null;
    packets.push(pkt);
  }
  return packets;
}

/** od: the last line is only the final offset, so every data line is cut by offsets. */
function packetFromEndMarked(g: OffsetLine[]): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < g.length - 1; i++) {
    const want = g[i + 1]!.offset - g[i]!.offset;
    const got = takeBytes(g[i]!.tokens, want, null, false).bytes;
    if (got.length < want) return null;
    out.push(...got);
  }
  return out;
}

/** A packet whose bytes may be masked: `known[i]` is 0 where the dump showed "??" (byte then 0). */
export interface MaskedPacket {
  bytes: Uint8Array;
  known: Uint8Array;
}

/**
 * Every packet found in the text (blank-line separated, or an offset that restarts at 0), keeping
 * masked bytes ("??") as unknowns.
 */
export function parseMaskedPackets(input: string): MaskedPacket[] {
  if (input.length > MAX_INPUT_CHARS) {
    throw new ToolError(T('error.tooLarge', { max: MAX_INPUT_CHARS }));
  }
  const blocks = input
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((b) => b.split('\n').filter((l) => l.trim() !== '' && !TCPDUMP_LINE.test(l)))
    .filter((ls) => ls.length > 0);
  if (blocks.length === 0) throw new ToolError(T('error.empty'));
  const packets: number[][] = [];
  for (const lines of blocks) {
    const viaOffsets = offsetBlock(lines);
    if (viaOffsets) packets.push(...viaOffsets);
    else packets.push(plainBlock(lines.join('\n')));
    if (packets.length > MAX_PACKETS) throw new ToolError(T('error.tooMany', { max: MAX_PACKETS }));
  }
  const nonEmpty = packets.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) throw new ToolError(T('error.empty'));
  return nonEmpty.map((p) => ({
    bytes: Uint8Array.from(p, (v) => (v === MASKED ? 0 : v)),
    known: Uint8Array.from(p, (v) => (v === MASKED ? 0 : 1)),
  }));
}

/** Decode every packet found in the text; masked bytes ("??") are refused here. */
export function parsePackets(input: string): Uint8Array[] {
  const packets = parseMaskedPackets(input);
  if (packets.some((p) => p.known.includes(0))) throw new ToolError(T('error.masked'));
  return packets.map((p) => p.bytes);
}
