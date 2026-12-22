import { defineTool, number, select, text, toggle } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { utf8Decode, utf8Encode } from '../../lib/bytes';
import { readability } from './_zerowidth';

const T = toolT('whitespace');
/** The parts of a reading's detail, listed ("space=0 tab=1, 8 bits per character"). */
const listParts = (...parts: (string | false)[]): string =>
  parts.filter((p): p is string => !!p).join(T('text.listSep'));

/** Table rows and map lines shown before the output is cut off. */
const MAX_SHOWN = 200;

export interface WsLine {
  /** The line without its trailing spaces and tabs. */
  text: string;
  /** The trailing run of spaces and tabs ('' if none). */
  ws: string;
}

/** Which family of readings a reading comes from (what `scheme` names). */
export type WsSchemeId = 'snow' | 'trailing' | 'lines' | 'gaps';

export interface Reading {
  id: WsSchemeId;
  scheme: string;
  detail: string;
  bytes: Uint8Array;
  text: string;
  score: number;
}

/** Split into lines (CRLF or LF), separating each line's trailing run of spaces and tabs. */
export function splitLines(input: string): WsLine[] {
  const raw = input.split(/\r?\n/);
  if (raw.length > 1 && raw[raw.length - 1] === '') raw.pop();
  return raw.map((line) => {
    const m = /[ \t]+$/.exec(line);
    return m ? { text: line.slice(0, m.index), ws: m[0] } : { text: line, ws: '' };
  });
}

function bitsToBytes(bits: number[], width: 7 | 8, msb: boolean, offset: number): Uint8Array {
  const n = Math.floor((bits.length - offset) / width);
  const out = new Uint8Array(Math.max(0, n));
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let b = 0; b < width; b++) {
      const bit = bits[offset + i * width + b]!;
      v = msb ? (v << 1) | bit : v | (bit << b);
    }
    out[i] = v;
  }
  return out;
}

function reading(
  [id, scheme]: [WsSchemeId, string],
  detail: string,
  bytes: Uint8Array,
): Reading | null {
  if (!bytes.length) return null;
  const text = utf8Decode(bytes);
  return { id, scheme, detail, bytes, text, score: readability(text) };
}

/** Every way of packing a bit stream into bytes: 8 or 7 bits, either bit order, either end. */
function framings(
  bits: number[],
  scheme: [WsSchemeId, string],
  detail: string,
  preferred = false,
): Reading[] {
  const out: Reading[] = [];
  for (const width of [8, 7] as const) {
    const rest = bits.length % width;
    for (const offset of rest ? [0, rest] : [0]) {
      for (const msb of [true, false]) {
        const r = reading(
          scheme,
          listParts(
            detail,
            T('detail.bitsPerChar', { n: width }),
            msb ? T('detail.msbFirst') : T('detail.lsbFirst'),
            offset > 0 && T('detail.skipFirst', { n: offset }),
          ),
          bitsToBytes(bits, width, msb, offset),
        );
        if (r) {
          const bonus = preferred && width === 8 && msb && !offset ? 8 : 0;
          out.push({ ...r, score: r.score * (rest ? 0.85 : 1) + bonus });
        }
      }
    }
  }
  return out;
}

/**
 * stegsnow's own layout: one tab, once per file, opens the data. From there the trailing
 * whitespace of each line is read as runs of spaces separated by tabs, one group per run (an
 * empty run is 0; the last run of a line has no tab). Null if a count exceeds 7.
 */
function snowGroups(lines: WsLine[]): number[] | null {
  const groups: number[] = [];
  let started = false;
  for (const { ws } of lines) {
    if (!ws || (!started && !ws.startsWith('\t'))) continue;
    const pieces = ws.slice(started ? 0 : 1).split('\t');
    started = true;
    if (!pieces[pieces.length - 1]) pieces.pop();
    for (const piece of pieces) {
      if (piece.length > 7) return null;
      groups.push(piece.length);
    }
  }
  return groups;
}

/**
 * Variant written by other tools: every line opens with its own tab, then "spaces then tab"
 * groups. Null if a count exceeds 7.
 */
function perLineGroups(lines: WsLine[], countTailSpaces: boolean): number[] | null {
  const groups: number[] = [];
  for (const { ws } of lines) {
    const first = ws.indexOf('\t');
    if (first < 0) continue;
    const pieces = ws.slice(first + 1).split('\t');
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      const isLast = i === pieces.length - 1;
      if (isLast && (!piece.length || !countTailSpaces)) continue;
      if (piece.length > 7) return null;
      groups.push(piece.length);
    }
  }
  return groups;
}

/** Valid UTF-8 without control characters (tabs and line breaks aside). */
const CLEAN_TEXT = /^(?:[\t\n\r]|[^\p{Cc}\p{Cn}\p{Co}\uFFFD])+$/u;

/** Every reading of the whitespace in the text, best first. */
export function decodeWhitespace(input: string): Reading[] {
  const lines = splitLines(input);
  const found: Reading[] = [];

  // 1. stegsnow (uncompressed, unencrypted). It writes the first bit of each group as the low
  // bit of the space count.
  const layouts = [
    { groups: snowGroups(lines), own: true, tail: false },
    { groups: perLineGroups(lines, false), own: false, tail: false },
    { groups: perLineGroups(lines, true), own: false, tail: true },
  ];
  for (const { groups, own, tail } of layouts) {
    if (!groups || groups.length < 3) continue;
    for (const groupMsb of [false, true]) {
      const bits = groups.flatMap((g) =>
        groupMsb ? [(g >> 2) & 1, (g >> 1) & 1, g & 1] : [g & 1, (g >> 1) & 1, (g >> 2) & 1],
      );
      for (const byteMsb of [true, false]) {
        const r = reading(
          ['snow', T('scheme.snow')],
          listParts(
            groupMsb ? T('detail.groupHigh') : T('detail.groupLow'),
            byteMsb ? T('detail.byteHigh') : T('detail.byteLow'),
            tail && T('detail.tailSpaces'),
          ),
          bitsToBytes(bits, 8, byteMsb, 0),
        );
        if (r) {
          // The layout stegsnow itself writes is far more structured than "one bit per blank": when
          // it gives clean text, that is the reading to show.
          if (own && !groupMsb && byteMsb && CLEAN_TEXT.test(r.text)) r.score += 25;
          found.push(r);
        }
      }
    }
  }

  // 2. Every trailing space or tab is one bit.
  const stream = lines.flatMap((l) => [...l.ws]);
  if (stream.length >= 8) {
    for (const spaceIsZero of [true, false]) {
      const bits = stream.map((c) => (c === ' ' ? (spaceIsZero ? 0 : 1) : spaceIsZero ? 1 : 0));
      found.push(
        ...framings(
          bits,
          ['trailing', T('scheme.trailing')],
          spaceIsZero ? T('detail.space0') : T('detail.space1'),
          spaceIsZero,
        ),
      );
    }
  }

  // 3. One bit per line: does the line end in whitespace?
  for (const skipBlank of [false, true]) {
    const used = lines.filter((l) => !skipBlank || l.text.trim() !== '');
    if (used.length < 8 || !used.some((l) => l.ws) || used.every((l) => l.ws)) continue;
    for (const marked of [1, 0]) {
      const bits = used.map((l) => (l.ws ? marked : 1 - marked));
      found.push(
        ...framings(
          bits,
          ['lines', T('scheme.lines')],
          listParts(
            marked ? T('detail.withWs') : T('detail.withoutWs'),
            skipBlank && T('detail.blankSkipped'),
          ),
        ),
      );
    }
  }

  // 4. Single or double space between words.
  const gaps = [...input.matchAll(/(?<=\S)( {1,2})(?=\S)/g)].map((m) => m[1]!.length);
  if (gaps.length >= 8 && gaps.includes(1) && gaps.includes(2)) {
    for (const doubleIsOne of [true, false]) {
      const bits = gaps.map((g) => (g === 2 ? (doubleIsOne ? 1 : 0) : doubleIsOne ? 0 : 1));
      found.push(
        ...framings(
          bits,
          ['gaps', T('scheme.gaps')],
          doubleIsOne ? T('detail.double1') : T('detail.double0'),
        ),
      );
    }
  }

  const ranked = found.map((c, i) => ({ c, i })).sort((a, b) => b.c.score - a.c.score || a.i - b.i);
  const seen = new Set<string>();
  const unique: Reading[] = [];
  for (const { c } of ranked) {
    if (!c.text || seen.has(c.text)) continue;
    seen.add(c.text);
    unique.push(c);
  }
  return unique;
}

// ---------- encoding ----------

const tabStop = (col: number) => (Math.floor(col / 8) + 1) * 8;

/** Display width of a line, with tabs expanding to the next multiple of 8. */
function columns(line: string): number {
  let col = 0;
  for (const ch of line) col = ch === '\t' ? tabStop(col) : col + 1;
  return col;
}

/**
 * Hide `secret` exactly as `stegsnow -m` does without -C or -p: a tab opens the data, the bits go
 * three at a time (first bit = low bit of the space count), groups are separated by a tab, a zero
 * group is a tab of its own, and lines stay under `lineLength` columns.
 */
export function encodeSnow(cover: string, secret: string, lineLength = 80): string {
  const bytes = utf8Encode(secret);
  const bits: number[] = [];
  for (const byte of bytes) for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1);
  while (bits.length % 3) bits.push(0);
  const groups: number[] = [];
  for (let i = 0; i < bits.length; i += 3)
    groups.push(bits[i]! + bits[i + 1]! * 2 + bits[i + 2]! * 4);

  const lines = splitLines(cover).map((l) => l.text);
  const out = [...lines];
  let next = 0;
  let started = false;
  for (let i = 0; i < out.length && next < groups.length; i++) {
    let line = out[i]!;
    let col = columns(line);
    let needsTab = false;
    if (!started) {
      if (tabStop(col) >= lineLength) continue;
      line += '\t';
      col = tabStop(col);
      started = true;
    }
    for (; next < groups.length; next++) {
      const n = groups[next]!;
      const from = needsTab ? tabStop(col) : col;
      if ((n ? from + n : tabStop(from)) >= lineLength) break;
      line += (needsTab ? '\t' : '') + (n ? ' '.repeat(n) : '\t');
      col = n ? from + n : tabStop(from);
      needsTab = n > 0;
    }
    out[i] = line;
  }
  if (next < groups.length) {
    throw new ToolError(
      T('error.snowRoom', {
        lines: lines.length,
        capacity: Math.floor((next * 3) / 8),
        columns: lineLength,
        needed: bytes.length,
      }),
    );
  }
  return out.join('\n') + (cover.endsWith('\n') ? '\n' : '');
}

/** Hide `secret` as one byte per line: 8 trailing characters, space = 0, tab = 1, high bit first. */
export function encodeBinary(cover: string, secret: string): string {
  const bytes = utf8Encode(secret);
  const lines = splitLines(cover).map((l) => l.text);
  if (lines.length < bytes.length) {
    throw new ToolError(T('error.binaryRoom', { lines: lines.length, needed: bytes.length }));
  }
  const out = lines.map((line, i) => {
    const byte = bytes[i];
    if (byte === undefined) return line;
    let bits = '';
    for (let b = 7; b >= 0; b--) bits += (byte >> b) & 1 ? '\t' : ' ';
    return line + bits;
  });
  return out.join('\n') + (cover.endsWith('\n') ? '\n' : '');
}

// ---------- the tool ----------

function visibleMap(lines: WsLine[]): string {
  return lines
    .slice(0, MAX_SHOWN)
    .map((l) => l.text + [...l.ws].map((c) => (c === '\t' ? '→' : '·')).join(''))
    .join('\n');
}

function preview(value: string, max = 70): string {
  const clean = [...value].map((ch) => (ch.codePointAt(0)! < 0x20 ? '·' : ch)).join('');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function looksTextual(value: string): boolean {
  if (!value.length) return false;
  let ok = 0;
  let total = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    total++;
    if (cp === 9 || cp === 10 || cp === 13 || (cp >= 0x20 && cp !== 0x7f && cp !== 0xfffd)) ok++;
  }
  return ok / total >= 0.9;
}

function decode(input: string): Output[] {
  const lines = splitLines(input);
  const withWs = lines.filter((l) => l.ws);
  const onlyWhitespace = /^[ \t\r\n]+$/.test(input) && input.length >= 20;
  if (!withWs.length) {
    throw new ToolError(T('error.noTrailing'));
  }
  const spaces = withWs.reduce((a, l) => a + [...l.ws].filter((c) => c === ' ').length, 0);
  const tabs = withWs.reduce((a, l) => a + [...l.ws].filter((c) => c === '\t').length, 0);
  const readings = decodeWhitespace(input);
  const out: Output[] = [];
  const best = readings[0];
  if (best) {
    const label = T('label.best', { scheme: best.scheme });
    out.push(
      looksTextual(best.text)
        ? { type: 'text', label, value: best.text }
        : { type: 'bytes', label, value: best.bytes, filename: 'hidden.bin' },
    );
    if (best.score < 35 || !looksTextual(best.text)) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('text.notPlain'),
      });
    }
    out.push({
      type: 'table',
      label: T('label.readings'),
      columns: [T('col.rank'), T('col.scheme'), T('col.detail'), T('col.score'), T('col.result')],
      rows: readings
        .slice(0, 12)
        .map((r, i) => [i + 1, r.scheme, r.detail, r.score.toFixed(1), preview(r.text)]),
      highlight: [0],
    });
  } else {
    out.push({
      type: 'note',
      level: 'warn',
      text: T('text.tooLittle'),
    });
  }
  out.push({
    type: 'kv',
    label: T('label.found'),
    entries: [
      [T('kv.lines'), String(lines.length)],
      [T('kv.linesWithWs'), T('value.of', { n: withWs.length, total: lines.length })],
      [T('kv.spaces'), String(spaces)],
      [T('kv.tabs'), String(tabs)],
    ],
  });
  out.push({
    type: 'text',
    label: lines.length > MAX_SHOWN ? T('label.mapCut', { max: MAX_SHOWN }) : T('label.map'),
    value: visibleMap(lines),
  });
  if (onlyWhitespace) {
    out.push({
      type: 'note',
      level: 'info',
      text: T('text.whitespaceLanguage'),
    });
  }
  return out;
}

function encode(
  cover: string,
  secret: string,
  scheme: 'snow' | 'binary',
  lineLength: number,
): Output[] {
  if (!secret) throw new ToolError(T('error.noSecret'));
  if (!cover.trim()) throw new ToolError(T('error.noCover'));
  const result =
    scheme === 'snow' ? encodeSnow(cover, secret, lineLength) : encodeBinary(cover, secret);
  const back = decodeWhitespace(result)[0];
  const ok = back?.text === secret;
  const used = splitLines(result).filter((l) => l.ws).length;
  return [
    {
      type: 'note',
      level: 'success',
      text: T('text.hidden', { count: utf8Encode(secret).length, lines: used }),
    },
    { type: 'text', label: T('label.stego'), value: result },
    {
      type: 'text',
      label: T('label.visibleMap'),
      value: visibleMap(splitLines(result)),
    },
    ok
      ? { type: 'note', level: 'success', text: T('text.roundTripOk') }
      : { type: 'note', level: 'warn', text: T('text.roundTripFail') },
  ];
}

const DEMO_COVER = [
  'Roses are red, violets are blue,',
  'this is a poem, nothing to see,',
  'the weather is fine and the sky is wide,',
  'a quiet walk beside the sea.',
  'We counted gulls along the shore,',
  'and shells and stones and driftwood too,',
  'then wandered home as evening fell,',
  'with sand on shoes and skies of blue.',
  'The lighthouse blinked its steady light,',
  'the tide came in, the tide went out,',
  'a fisherman mended his nets,',
  'and children ran about and shout.',
  'The market closed, the lanterns glowed,',
  'a fiddler played a tune or two,',
  'and nothing much was said that night,',
  'but all of it was good and true.',
].join('\n');

export default defineTool({
  id: 'whitespace',
  name: 'Whitespace steganography',
  category: 'stego',
  description:
    'Read messages hidden in trailing spaces and tabs (stegsnow and simple bit schemes), or hide your own.',
  tags: [
    'snow',
    'stegsnow',
    'trailing spaces',
    'tabs',
    'spaces',
    'whitespace language',
    'invisible',
  ],
  input: 'text',
  placeholder: 'Paste text whose lines may end in invisible spaces and tabs (or open the file)',
  options: {
    mode: toggle('Mode', [
      { value: 'decode', label: 'Decode' },
      { value: 'encode', label: 'Encode' },
    ]),
    scheme: select(
      'Hide with',
      [
        { value: 'snow', label: 'stegsnow (3 bits per group)' },
        { value: 'binary', label: 'Binary (space=0, tab=1)' },
      ],
      'snow',
      { showIf: (v) => v.mode === 'encode' },
    ),
    secret: text('Secret message', '', {
      placeholder: 'flag{...}',
      showIf: (v) => v.mode === 'encode',
    }),
    lineLength: number('Line length', 80, {
      min: 20,
      max: 400,
      showIf: (v) => v.mode === 'encode' && v.scheme === 'snow',
      hint: 'stegsnow -l: keep lines shorter than this',
    }),
  },
  examples: [
    {
      label: 'Hidden stegsnow message',
      input: encodeSnow(DEMO_COVER, 'flag{snow_falls}'),
      expect: 'flag{snow_falls}',
    },
    {
      label: 'Space = 0, tab = 1',
      input: encodeBinary(DEMO_COVER, 'flag{ws_bits}'),
      expect: 'flag{ws_bits}',
    },
    {
      label: 'Hide a message',
      input: DEMO_COVER,
      options: { mode: 'encode', secret: 'flag{ws_hides}' },
      expect: 'Round-trip check passed',
    },
  ],
  detect({ text: t }) {
    if (!t) return null;
    if (/^[ \t\r\n]+$/.test(t) && t.length >= 20) {
      return {
        score: 0.5,
        reason: T('detect.program'),
      };
    }
    const lines = splitLines(t).filter((l) => l.text.trim() !== '');
    if (lines.length < 3) return null;
    const marked = lines.filter((l) => l.ws);
    // Tabs at the end of lines are rare in prose and code: a couple of them are enough.
    const tabbed = marked.filter((l) => l.ws.includes('\t'));
    if (tabbed.length >= 2) {
      return {
        score: 0.85,
        options: { mode: 'decode' },
        reason: T('detect.tabs', { count: lines.length, marked: marked.length }),
      };
    }
    // Spaces only: needs many lines, and two trailing spaces everywhere is just Markdown.
    if (marked.length < 3 || marked.length / lines.length < 0.4) return null;
    if (marked.every((l) => l.ws === '  ')) return null;
    return {
      score: 0.6,
      options: { mode: 'decode' },
      reason: T('detect.spaces', { count: lines.length, marked: marked.length }),
    };
  },
  run(input, { mode, scheme, secret, lineLength }) {
    return mode === 'encode' ? encode(input, secret, scheme, lineLength) : decode(input);
  },
});
