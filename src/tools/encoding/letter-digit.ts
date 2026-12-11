import { bool, defineTool, text } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { isValidUtf8, utf8Decode } from '../../lib/bytes';
import {
  collectStreams,
  decodeStream,
  describeScheme,
  judge,
  type Layer,
  MIN_BLOCKS,
  parseExpected,
  peel,
  rankReadings,
  streamFromPattern,
  streamsForForced,
} from './_letter-digit';

const T = toolT('letter-digit');

const MAX_LAYERS = 6;
/** detect() only looks at the start of a sample, to stay cheap on the page. */
const DETECT_CHARS = 65536;

function parsePattern(src: string): RegExp {
  try {
    return new RegExp(src, 'g');
  } catch (e) {
    throw new ToolError(T('error.badPattern', { reason: (e as Error).message }));
  }
}

function layerOutputs(layer: Layer, index: number, total: number): Output[] {
  const label = total > 1 ? T('label.layer', { n: index + 1 }) : T('label.decoded');
  const ext = layer.sig?.ext ?? (isValidUtf8(layer.bytes) ? 'txt' : 'bin');
  const out: Output[] = [
    {
      type: 'bytes',
      label,
      value: layer.bytes,
      filename: `layer${index + 1}.${ext}`,
    },
  ];
  if (layer.sig) {
    out.push({
      type: 'note',
      level: 'success',
      text: T('note.file', { n: index + 1, type: layer.sig.name }),
    });
  }
  return out;
}

export default defineTool({
  id: 'letter-digit',
  name: 'Letter+digit block decoder (unknown code solver)',
  category: 'encoding',
  description:
    'Solve a home-made code where blocks of letters and digits (HM25, AB12, K7…) each hide bytes as letter index × 10 + digit. Finds the block layout, whether A = 0 or 1 and which digit goes with which letter by trying them all and keeping the one that gives a file, a flag, HTML or readable text. Peels nested layers.',
  tags: [
    'letter digit',
    'lettre chiffre',
    'positional',
    'positionnel',
    'custom encoding',
    'encodage inconnu',
    'encodage maison',
    'unknown encoding',
    'brute force encoding',
    'known plaintext',
    'clair connu',
    'id',
    'ids',
    'blocks',
    'blocs',
    'mixed radix',
    'nested',
    'imbriqué',
  ],
  input: 'text',
  placeholder:
    'Paste the text holding the blocks, e.g. lines like id="HM25" … or a list HM25 QB37 LA06',
  live: false,
  options: {
    expect: text('Expected plaintext (optional)', '', {
      hint: 'What the result should contain or start with, as text (<html, flag{) or hex (FFD8, 504B0304). The scheme that produces it wins.',
    }),
    pattern: text('Where the blocks are (optional regex)', '', {
      hint: 'Leave empty to find the blocks automatically. Otherwise a regex whose group 1 is the blocks, e.g. id="([A-Z0-9]{4})" or codes="([^"]*)" (separators inside are dropped).',
    }),
    layers: bool('Peel nested layers', true, {
      hint: 'When the result is text that holds more blocks of the same kind, decode those too.',
    }),
  },
  examples: [
    {
      label: 'Blocks hidden in id fields',
      input:
        'id="GL02" t=0\nid="GH20" t=4\nid="IH40" t=8\nid="MK38" t=2\nid="KL16" t=6\nid="LK61" t=0\nid="LJ45" t=4\nid="KK05" t=8\nid="KK35" t=2\nid="LM65" t=6\nid="GE07" t=0\nid="LG22" t=4',
      expect: 'FTF{letter_digit}',
    },
  ],
  run(input: string, { expect, pattern, layers }) {
    if (!input.trim()) throw new ToolError(T('error.empty'));
    const expected = parseExpected(expect);
    const streams = pattern.trim()
      ? streamsForForced(streamFromPattern(input, parsePattern(pattern.trim())))
      : collectStreams(input);
    const readings = rankReadings(streams, expected);
    if (!readings.length) throw new ToolError(T('error.noBlocks', { min: MIN_BLOCKS }));
    const best = readings[0]!;
    const out: Output[] = [];

    const stream = streams.get(best.scheme.shape)!;
    const full = decodeStream(stream, best.scheme);
    const j = judge(full.bytes, full.overflow, expected);
    const first: Layer = {
      scheme: best.scheme,
      blocks: best.blocks,
      bytes: full.bytes,
      overflow: full.overflow,
      looks: j.looks,
      sig: j.sig,
    };
    const all = layers && !full.overflow ? peel(first, MAX_LAYERS) : [first];

    if (best.looks === 'noise' || full.overflow) {
      out.push({ type: 'note', level: 'warn', text: T('note.unsure') });
    } else {
      out.push({
        type: 'note',
        level: 'success',
        text: T('note.found', {
          scheme: describeScheme(best.scheme),
          blocks: best.blocks,
          layers: all.length,
        }),
      });
    }
    out.push({
      type: 'kv',
      label: T('label.rule'),
      entries: [
        [T('kv.shape'), best.scheme.shape],
        [T('kv.formula'), T('value.formula', { base: best.scheme.base })],
        [T('kv.pairs'), best.scheme.pairing.map((d, i) => `L${i + 1}+D${d + 1}`).join(', ')],
        [T('kv.blocks'), String(best.blocks)],
        [T('kv.bytes'), String(full.bytes.length)],
      ],
    });

    all.forEach((layer, i) => out.push(...layerOutputs(layer, i, all.length)));
    const last = all[all.length - 1]!;
    if (!last.sig && isValidUtf8(last.bytes)) {
      out.push({ type: 'text', label: T('label.text'), value: utf8Decode(last.bytes) });
    }
    if (last.sig?.ext === 'zip') out.push({ type: 'note', level: 'info', text: T('note.zip') });

    out.push({
      type: 'table',
      label: T('label.readings'),
      columns: [T('col.scheme'), T('col.blocks'), T('col.looks'), T('col.preview')],
      rows: readings
        .slice(0, 12)
        .map((r) => [
          describeScheme(r.scheme),
          r.blocks,
          r.overflow ? T('looks.overflow') : T(`looks.${r.looks}`),
          r.preview,
        ]),
      highlight: [0],
    });
    return out;
  },
  detect({ text: sample }) {
    if (!sample) return null;
    const readings = rankReadings(collectStreams(sample.slice(0, DETECT_CHARS)), null, 3);
    const best = readings[0];
    if (!best || best.blocks < 32 || best.overflow) return null;
    if (best.looks === 'noise' || best.looks === 'text') return null;
    return { score: 0.6, reason: T('detect.reason', { shape: best.scheme.shape }) };
  },
});
