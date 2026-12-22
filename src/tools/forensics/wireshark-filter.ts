import { defineTool, toggle } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { buildFilter, explainFilter, FIELDS } from './_wireshark';

const T = toolT('wireshark-filter');

function explain(src: string): Output[] {
  const ex = explainFilter(src);
  const out: Output[] = [{ type: 'text', label: T('label.meaning'), value: ex.paraphrase }];
  if (ex.fields.length)
    out.push({
      type: 'table',
      label: T('label.fields'),
      columns: [T('col.field'), T('col.meaning')],
      rows: ex.fields.map((f) => [f.field, f.meaning]),
    });
  for (const w of ex.warnings) out.push({ type: 'note', level: 'warn', text: w });
  if (!ex.fields.length && !ex.warnings.length)
    out.push({ type: 'note', level: 'info', text: T('note.noFields') });
  return out;
}

function build(src: string): Output[] {
  const r = buildFilter(src);
  const out: Output[] = [];
  if (r.filter) out.push({ type: 'text', label: T('label.filter'), value: r.filter });
  else out.push({ type: 'note', level: 'error', text: T('note.nothing') });
  if (r.clauses.length)
    out.push({
      type: 'table',
      label: T('label.clauses'),
      columns: [T('col.input'), T('col.display')],
      rows: r.clauses.map((c) => [c.from, c.to]),
    });
  for (const w of r.warnings) out.push({ type: 'note', level: 'warn', text: w });
  return out;
}

export default defineTool({
  id: 'wireshark-filter',
  name: 'Wireshark filter helper',
  category: 'forensics',
  description:
    'Explain a Wireshark display filter field by field with its gotchas, or build one from capture-filter (BPF) syntax and plain clauses like "tcp port 80".',
  tags: [
    'wireshark',
    'display filter',
    'filtre wireshark',
    'tshark',
    'bpf',
    'capture filter',
    'pcap filter',
    'ip.addr',
    'tcp.port',
    'packet filter',
  ],
  input: 'text',
  options: {
    mode: toggle('Mode', [
      { value: 'build', label: 'Build' },
      { value: 'explain', label: 'Explain' },
    ]),
  },
  placeholder: 'tcp port 80\nhost 10.0.0.1',
  examples: [
    {
      label: 'Build from BPF-style clauses',
      input: 'tcp port 80\nhost 10.0.0.1',
      options: { mode: 'build' },
      expect: 'tcp.port == 80',
    },
    {
      label: 'A bare address becomes ip.addr',
      input: '192.168.1.5',
      options: { mode: 'build' },
      expect: 'ip.addr == 192.168.1.5',
    },
    {
      label: 'Explain a display filter',
      input: 'ip.addr == 10.0.0.1 && tcp.port == 80',
      options: { mode: 'explain' },
      expect: 'TCP port',
    },
    {
      label: 'Catch the ip.addr != trap',
      input: 'ip.addr != 10.0.0.1',
      options: { mode: 'explain' },
      expect: 'Wireshark 3.6',
    },
  ],
  detect({ text }) {
    if (text === null) return null;
    const t = text.trim();
    if (t === '' || t.length > 2000) return null;
    const known = Object.keys(FIELDS).some((f) => t.includes(f));
    const bpf = /\b(host|port|ether|net)\b/i.test(t) && /\d/.test(t);
    if (known) return { score: 0.6, reason: T('detect.explain') };
    if (bpf) return { score: 0.45, reason: T('detect.build') };
    return null;
  },
  run(input, { mode }) {
    const src = input.trim();
    if (src === '') throw new ToolError(T('error.empty'));
    return mode === 'explain' ? explain(src) : build(src);
  },
});
