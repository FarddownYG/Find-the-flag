import { defineTool, text } from '../../core/define';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { collectSeries, hunt, knockSequences } from './_covert';
import { parseInput } from './_frame-input';

const T = toolT('covert-channels');

const SHOWN = 15;
const MAX_FRAMES = 50_000;
const preview = (s: string) =>
  Array.from(s.slice(0, 64), (c) =>
    c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) < 0x7f ? c : '·',
  ).join('') + (s.length > 64 ? '…' : '');

export default defineTool({
  id: 'covert-channels',
  name: 'Covert channels in packet headers',
  category: 'forensics',
  description:
    'A capture whose data hides in the headers: reads IP ID, TTL, TOS, TCP sequence / window / ports, ICMP id / seq, lengths and timing per conversation, and tries every usual encoding.',
  tags: [
    'covert channel',
    'canal caché',
    'network steganography',
    'stéganographie réseau',
    'ip id',
    'ttl',
    'tcp sequence',
    'timing channel',
    'port knocking',
    'port-knock',
    'pcap',
    'pcapng',
    'exfiltration',
  ],
  input: 'bytes',
  placeholder: 'Drop a .pcap / .pcapng capture (or paste frames in hex, blank line between frames)',
  options: {
    flag: text('Flag format', '', {
      placeholder: 'ftf\\{[^}]+\\}',
      hint: 'Optional regular expression for your flag format, on top of the default word{...}.',
    }),
  },
  examples: [
    {
      label: 'IP ID, TTL bits and timing',
      input: { sample: 'covert-headers.pcap' },
      expect: 'ftf{ip_id_covert}',
    },
  ],
  run({ bytes }, { flag }) {
    const parsed = parseInput(bytes, 'auto', MAX_FRAMES);
    const series = collectSeries(parsed.frames);
    const { candidates, tested } = hunt(series, flag.trim() || undefined);
    const out: Output[] = [];
    for (const n of parsed.notes) out.push({ type: 'note', level: 'info', text: n });
    const flows = new Set(series.map((s) => s.flow)).size;
    const flags = candidates.filter((c) => c.flag);
    out.push({
      type: 'note',
      level: flags.length ? 'success' : candidates.length ? 'info' : 'warn',
      text: T('note.summary', {
        frames: parsed.frames.length,
        flows,
        series: tested.length,
        found: candidates.length,
      }),
    });
    for (const c of flags.slice(0, 5)) {
      out.push({
        type: 'note',
        level: 'success',
        text: T('note.flag', { flag: c.flag!, field: c.field, flow: c.flow, method: c.method }),
      });
    }
    if (candidates.length) {
      out.push({
        type: 'table',
        label: T('label.candidates'),
        columns: [T('col.flow'), T('col.field'), T('col.method'), T('col.bytes'), T('col.preview')],
        rows: candidates
          .slice(0, SHOWN)
          .map((c) => [c.flow, c.field, c.method, c.bytes.length, preview(c.text)]),
        highlight: [0],
      });
      const best = candidates[0]!;
      out.push({
        type: 'text',
        label: T('label.best', { field: best.field, method: best.method }),
        value: best.text,
      });
      out.push({
        type: 'bytes',
        label: T('label.bestBytes'),
        value: best.bytes,
        filename: 'covert.bin',
      });
    }
    const knocks = knockSequences(series);
    if (knocks.length) {
      out.push({
        type: 'table',
        label: T('label.knock'),
        columns: [T('col.flow'), T('col.ports')],
        rows: knocks.map((k) => [k.flow, k.ports.join(', ')]),
      });
    }
    out.push({
      type: 'table',
      label: T('label.tested'),
      columns: [T('col.flow'), T('col.field'), T('col.values'), T('col.verdict')],
      rows: tested.map((t) => [t.flow, t.field, t.n, T(`verdict.${t.verdict}`)]),
    });
    return out;
  },
});
