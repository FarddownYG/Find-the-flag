import { bool, defineTool, select } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { utf8Decode } from '../../lib/bytes';
import { readability } from './_zerowidth';

const T = toolT('case-stego');

const UPPER = /\p{Lu}/u;
const LOWER = /\p{Ll}/u;
const ASCII_LETTER = /[A-Za-z]/;

/** Pack a bit stream into bytes, `width` bits each (trailing partial byte dropped). */
function bitsToBytes(bits: number[], width: number, msb: boolean): Uint8Array {
  const n = Math.floor(bits.length / width);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let b = 0; b < width; b++) {
      const bit = bits[i * width + b]!;
      v = msb ? (v << 1) | bit : v | (bit << b);
    }
    out[i] = v;
  }
  return out;
}

/** Trailing NUL bytes are the un-cased tail of the carrier (all one case); drop them for reading. */
function trimNul(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return bytes.subarray(0, end);
}

interface Reading {
  convention: string;
  text: string;
  score: number;
}

export default defineTool({
  id: 'case-stego',
  name: 'Case steganography (hidden in UPPER/lower)',
  category: 'stego',
  description:
    'Read a message hidden in the letter case of a text: each letter is one bit — uppercase or lowercase. Tries both conventions (uppercase = 1 and uppercase = 0) and groups the bits into bytes. Spaces, digits and punctuation are ignored. The opposite of writing a message by ShOuTiNg some letters.',
  tags: [
    'case',
    'letter case',
    'casse',
    'majuscule',
    'minuscule',
    'maj/min',
    'uppercase',
    'lowercase',
    'capital letters',
    'case stego',
    'case fold',
    'caps',
    'text steganography',
    'texte caché',
    'hidden message',
    'bits',
    'binary',
  ],
  input: 'text',
  placeholder: 'Paste the text whose UPPER/lower case hides a message (e.g. a web page body)',
  live: true,
  options: {
    letters: select(
      'Which letters carry a bit',
      [
        { value: 'ascii', label: 'A–Z / a–z only' },
        { value: 'all', label: 'Every cased letter (é, ñ, Σ…)' },
      ],
      'ascii',
      {
        hint: 'Most case encoders only touch unaccented A–Z. Switch to every cased letter if A–Z gives nothing.',
      },
    ),
    width: select(
      'Bits per character',
      [
        { value: '8', label: '8 (bytes / UTF-8)' },
        { value: '7', label: '7 (ASCII)' },
      ],
      '8',
      { hint: '8 is the usual choice. 7 fits messages packed as 7-bit ASCII.' },
    ),
    msb: bool('Most-significant bit first', true, {
      hint: 'On = the first letter is the high bit of each character. Off = low bit first.',
    }),
  },
  examples: [
    {
      label: 'A word hidden in the case',
      // "hi" = 0x68 0x69 = 01101000 01101001, uppercase = 1, over a plain carrier.
      input: 'tHE lAzy reD FoX naPs by an old gate while two calm owls hum softly',
      expect: 'hi',
    },
  ],
  run(text: string, { letters, width, msb }) {
    const cased = Array.from(text).filter((c) => UPPER.test(c) || LOWER.test(c));
    const pool = letters === 'ascii' ? cased.filter((c) => ASCII_LETTER.test(c)) : cased;
    if (pool.length < 8) {
      throw new ToolError(T('error.tooFew', { count: pool.length }));
    }
    const w = width === '7' ? 7 : 8;
    const upperCount = pool.filter((c) => UPPER.test(c)).length;

    const out: Output[] = [];
    out.push({
      type: 'kv',
      label: T('label.stats'),
      entries: [
        [T('kv.letters'), String(pool.length)],
        [T('kv.upper'), `${upperCount} (${Math.round((upperCount / pool.length) * 100)}%)`],
        [T('kv.bytes'), String(Math.floor(pool.length / w))],
      ],
    });

    // Both conventions: uppercase = 1, and uppercase = 0. The printable one is the message.
    const readings: Reading[] = (
      [
        [T('conv.upperOne'), true],
        [T('conv.upperZero'), false],
      ] as const
    ).map(([convention, upperIsOne]) => {
      const bits = pool.map((c) => (UPPER.test(c) ? (upperIsOne ? 1 : 0) : upperIsOne ? 0 : 1));
      const read = utf8Decode(trimNul(bitsToBytes(bits, w, msb)));
      return { convention, text: read, score: readability(read) };
    });
    readings.sort((a, b) => b.score - a.score);
    const best = readings[0]!;

    if (best.score > 0.25 && best.text.trim()) {
      out.push({ type: 'text', label: T('label.message'), value: best.text });
      out.push({
        type: 'note',
        level: 'success',
        text: T('note.found', { convention: best.convention }),
      });
    } else {
      out.push({ type: 'note', level: 'info', text: T('note.unclear') });
    }

    out.push({
      type: 'table',
      label: T('label.readings'),
      columns: [T('col.convention'), T('col.score'), T('col.result')],
      rows: readings.map((r) => [
        r.convention,
        `${Math.round(r.score * 100)}%`,
        r.text.replace(/\n/g, '⏎') || T('value.empty'),
      ]),
      highlight: best.score > 0.25 ? [0] : [],
    });

    return out;
  },
  detect() {
    return null;
  },
});
