import { bool, defineTool, select } from '../../core/define';
import type { Output } from '../../core/types';
import { buildWriteup, codeBlock, mdTable, type WriteupSection } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { FRAME_EXAMPLES } from './_frame-fixtures';
import { parseInput, type StartMode } from './_frame-input';
import type { FcsMode, Frame } from './_frame-model';
import { embedded, fieldName, solve, type Check, type Result } from './_frame-solve';
import { dissect } from './_packet-dissect';
import { parseMaskedPackets } from './_packet-dump';

const T = toolT('frame-analyzer');

const hx = (n: number, w = 2) => `0x${n.toString(16).padStart(w, '0')}`;

const VERDICT: Record<Check['verdict'], string> = {
  ok: 'verdict.ok',
  altered: 'verdict.altered',
  unverifiable: 'verdict.unverifiable',
  absent: 'verdict.absent',
};

function hexOf(f: Frame, off: number, len: number): string {
  const parts: string[] = [];
  for (let i = off; i < Math.min(off + len, f.bytes.length, off + 16); i++)
    parts.push(f.known[i] ? f.bytes[i]!.toString(16).padStart(2, '0') : '??');
  return parts.join(' ') + (len > 16 ? ' …' : '');
}

/** Every byte of a frame in hex, "??" where unknown. */
const frameHex = (f: Frame): string =>
  Array.from(f.bytes, (b, o) => (f.known[o] ? b.toString(16).padStart(2, '0') : '??')).join(' ');

/** The masked bytes, in frame then offset order: the flag candidate. */
function candidate(r: Result): { hex: string; ascii: string | null; complete: boolean } {
  const parts: string[] = [];
  const vals: number[] = [];
  let complete = true;
  r.frames.forEach((f) => {
    for (let o = 0; o < f.bytes.length; o++) {
      if (!f.masked[o]) continue;
      if (f.known[o]) {
        parts.push(f.bytes[o]!.toString(16).padStart(2, '0'));
        vals.push(f.bytes[o]!);
      } else {
        parts.push('??');
        complete = false;
      }
    }
  });
  const ascii =
    complete && vals.length && vals.every((v) => v >= 0x20 && v < 0x7f)
      ? String.fromCharCode(...vals)
      : null;
  return { hex: parts.join(''), ascii, complete };
}

function checkRows(r: Result): (string | number)[][] {
  return r.checks.map((c) => {
    const w = c.id === 'fcs' ? 8 : 4;
    return [
      r.frames[c.frame]!.no,
      c.name,
      c.stored === null ? '??' : hx(c.stored, w),
      c.expected === null ? T('v.needs', { n: c.missing }) : hx(c.expected, w),
      T(VERDICT[c.verdict]) + (c.basis ? ` · ${T('v.basis')}` : ''),
    ];
  });
}

function fillRows(r: Result): (string | number)[][] {
  const rows: (string | number)[][] = [];
  r.frames.forEach((f, i) => {
    for (let o = 0; o < f.bytes.length; o++) {
      if (!f.masked[o]) continue;
      const fill = r.fills.find((x) => x.frame === i && x.off === o);
      rows.push([
        f.no,
        o,
        fieldName(r, i, o),
        fill ? hx(fill.value) : '??',
        fill ? T(`conf.${fill.conf}`) : T('conf.unknown'),
        fill ? fill.why : T('why.none'),
      ]);
    }
  });
  return rows;
}

function deltaRows(r: Result): (string | number)[][] {
  return r.deltas.map((d) => [
    `${r.frames[d.req]!.no} → ${r.frames[d.rep]!.no}`,
    hx(d.ckReq, 4),
    hx(d.ckRep, 4),
    hx(d.delta, 4),
    hx(d.expected, 4),
    d.ok ? T('delta.ok', { type: d.impliedType ?? '?' }) : T('delta.off'),
  ]);
}

/** Field tables of one frame (shared dissector), with masked / rebuilt bytes marked. */
function frameTables(r: Result, i: number): Output[] {
  const f = r.frames[i]!;
  const s = r.structs[i]!;
  const start = f.link === 'ip' ? 'ip' : f.link === 'sll' ? 'linux-sll' : 'ethernet';
  const d = dissect(f.bytes, start, { checksumNotes: false });
  const ckOffs = new Map<number, Check>();
  for (const c of r.checks) {
    if (c.frame !== i || c.id === 'fcs') continue;
    const off = c.id === 'ipv4' ? s.l3!.off + 10 : s.l4!.ck;
    ckOffs.set(off, c);
  }
  const out: Output[] = [];
  const label = T('label.frame', { n: f.no });
  out.push({
    type: 'note',
    level: 'info',
    text: `${label} · ${d.chain.join(' → ')}${d.flow ? ` · ${d.flow}` : ''} (${T('v.bytes', { n: f.bytes.length })})`,
  });
  for (const layer of d.layers) {
    const rows = layer.fields.map((fl) => {
      let value = fl.value;
      let hex = fl.hex;
      if (fl.off >= 0 && fl.len > 0) {
        let unknown = 0;
        let rebuilt = 0;
        for (let o = fl.off; o < fl.off + fl.len; o++) {
          if (!f.masked[o]) continue;
          if (f.known[o]) rebuilt++;
          else unknown++;
        }
        hex = hexOf(f, fl.off, fl.len);
        const ck = ckOffs.get(fl.off);
        if (ck)
          value = `${ck.stored === null ? '??' : hx(ck.stored, 4)} (${T(VERDICT[ck.verdict])})`;
        if (unknown) value = `?? (${T('v.masked')})`;
        else if (rebuilt) value = `${value} [${T('v.rebuilt')}]`;
      }
      return [fl.label, value, fl.off >= 0 ? fl.off : '', hex];
    });
    out.push({
      type: 'table',
      label: `${label} · ${layer.name}`,
      columns: [T('col.field'), T('col.value'), T('col.offset'), T('col.hex')],
      rows,
    });
  }
  if (s.fcs) {
    const fc = r.checks.find((c) => c.frame === i && c.id === 'fcs');
    out.push({
      type: 'table',
      label: `${label} · Ethernet FCS`,
      columns: [T('col.field'), T('col.value'), T('col.offset'), T('col.hex')],
      rows: [
        [
          'FCS (CRC-32)',
          fc ? `${fc.stored === null ? '??' : hx(fc.stored, 8)} (${T(VERDICT[fc.verdict])})` : '',
          s.fcs.off,
          hexOf(f, s.fcs.off, 4),
        ],
      ],
    });
  }
  return out;
}

function writeup(r: Result, cand: ReturnType<typeof candidate>, inputHex: string): string {
  const sections: WriteupSection[] = [];
  const masked = r.frames.reduce((n, f) => n + f.masked.reduce((s, v) => s + v, 0), 0);
  sections.push({
    heading: T('wu.context'),
    body:
      T('wu.contextBody', { frames: r.frames.length, masked }) +
      '\n\n' +
      codeBlock('text', inputHex),
  });
  sections.push({
    heading: T('wu.checksums'),
    body:
      T('wu.checksumsBody') +
      '\n\n' +
      mdTable(
        [T('col.frame'), T('col.check'), T('col.stored'), T('col.recomputed'), T('col.verdict')],
        checkRows(r),
      ),
  });
  if (r.pairs.length) {
    const rows = r.pairs.map((p) => [
      r.frames[p.req]!.no,
      r.frames[p.rep]!.no,
      p.kind,
      p.sameSegment ? T('v.yes') : T('v.no'),
    ]);
    sections.push({
      heading: T('wu.pairs'),
      body:
        T('note.ingress') +
        '\n\n' +
        mdTable([T('col.request'), T('col.reply'), T('col.kind'), T('col.segment')], rows),
    });
  }
  if (r.deltas.length) {
    sections.push({
      heading: T('wu.delta'),
      body:
        T('note.deltaLever') +
        '\n\n' +
        mdTable(
          [T('col.pair'), 'ck(req)', 'ck(reply)', 'Δ', T('col.expected'), T('col.verdict')],
          deltaRows(r),
        ),
    });
  }
  if (masked) {
    sections.push({
      heading: T('wu.rebuild'),
      body: mdTable(
        [
          T('col.frame'),
          T('col.offset'),
          T('col.field'),
          T('col.value'),
          T('col.confidence'),
          T('col.how'),
        ],
        fillRows(r),
      ),
    });
  }
  sections.push({
    heading: T('wu.trace'),
    body: r.trace.map((t, i) => `${i + 1}. ${t}`).join('\n'),
  });
  if (masked) {
    sections.push({
      heading: T('wu.result'),
      body:
        `\`${cand.hex}\`` +
        (cand.ascii ? ` (ASCII \`${cand.ascii}\`)` : '') +
        (cand.complete ? '' : `\n\n${T('note.incomplete', { n: r.unresolved.length })}`),
    });
  }
  return buildWriteup(sections, { title: T('wu.title') });
}

export default defineTool({
  id: 'frame-analyzer',
  name: 'Frame analyzer (masked fields, checksums)',
  category: 'forensics',
  description:
    'Several frames with masked bytes (??): recompute every checksum, pair requests with replies, prove a field with the checksum delta and rebuild what is hidden.',
  tags: [
    'frame analyzer',
    'analyseur de trames',
    'trame altérée',
    'transmission altérée',
    'masked bytes',
    'champs masqués',
    'checksum',
    'checksum delta',
    'icmpv6',
    'ipv6',
    'vlan',
    'qinq',
    '802.1q',
    '802.1ad',
    'fcs',
    'crc32',
    'pseudo-header',
    'echo request',
    'echo reply',
    '6to4',
    'ethernet',
    'root-me',
  ],
  input: 'bytes',
  placeholder:
    'Hex of one or more frames, blank line between frames, ?? for a hidden byte. Or "Field: value" lines, or a .pcap / .pcapng file.',
  options: {
    fcs: select(
      'Ethernet FCS',
      [
        { value: 'auto', label: 'Auto' },
        { value: 'present', label: 'Present (last 4 bytes)' },
        { value: 'absent', label: 'Absent' },
      ],
      'auto',
      {
        hint: 'Auto: the last 4 bytes are the FCS when their CRC-32 matches, or when exactly 4 bytes follow the IP packet.',
      },
    ),
    start: select(
      'Frames start with',
      [
        { value: 'auto', label: 'Auto' },
        { value: 'ethernet', label: 'Ethernet' },
        { value: 'ip', label: 'IP (v4 / v6)' },
      ],
      'auto',
    ),
    writeup: bool('Markdown writeup', false, {
      hint: 'Adds a writeup: checksums, pairs, delta test, rebuilt bytes and how they were found.',
    }),
  },
  examples: FRAME_EXAMPLES,
  detect({ text }) {
    if (!text || !text.includes('??') || text.length < 40 || text.length > 200_000) return null;
    try {
      const pk = parseMaskedPackets(text);
      const big = pk.some((p) => p.bytes.length >= 20);
      if (big && pk.some((p) => p.known.includes(0)))
        return { score: 0.95, reason: T('detect.masked') };
    } catch {
      return null;
    }
    return null;
  },
  run(input, { fcs, start, writeup: wantWriteup }) {
    const parsed = parseInput(input.bytes, start as StartMode);
    const inputHex = parsed.frames.map(frameHex).join('\n\n');
    const r = solve(parsed.frames, fcs as FcsMode);
    const out: Output[] = [];
    const masked = r.frames.reduce((n, f) => n + f.masked.reduce((s, v) => s + v, 0), 0);
    const rebuilt = masked - r.unresolved.length;
    const altered = r.checks.filter((c) => c.verdict === 'altered').length;
    for (const n of parsed.notes) out.push({ type: 'note', level: 'info', text: n });
    out.push({
      type: 'note',
      level: r.unresolved.length || altered ? 'warn' : 'success',
      text: T('note.summary', {
        frames: r.frames.length,
        masked,
        rebuilt,
        left: r.unresolved.length,
        altered,
      }),
    });
    const cand = candidate(r);
    if (masked) {
      const entries: [string, string][] = [[T('kv.hex'), cand.hex]];
      if (cand.ascii) entries.push([T('kv.ascii'), cand.ascii]);
      entries.push([
        T('kv.status'),
        cand.complete ? T('v.complete') : T('note.incomplete', { n: r.unresolved.length }),
      ]);
      out.push({ type: 'kv', label: T('label.candidate'), entries });
      out.push({
        type: 'table',
        label: T('label.masked'),
        columns: [
          T('col.frame'),
          T('col.offset'),
          T('col.field'),
          T('col.value'),
          T('col.confidence'),
          T('col.how'),
        ],
        rows: fillRows(r),
      });
    }
    const crows = checkRows(r);
    if (crows.length) {
      out.push({
        type: 'table',
        label: T('label.checksums'),
        columns: [
          T('col.frame'),
          T('col.check'),
          T('col.stored'),
          T('col.recomputed'),
          T('col.verdict'),
        ],
        rows: crows,
        highlight: r.checks.flatMap((c, j) => (c.verdict === 'altered' ? [j] : [])),
      });
    }
    for (const c of r.checks) {
      if (c.verdict !== 'altered') continue;
      const w = c.id === 'fcs' ? 8 : 4;
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.altered', {
          frame: r.frames[c.frame]!.no,
          check: c.name,
          stored: hx(c.stored ?? 0, w),
          expected: hx(c.expected ?? 0, w),
        }),
      });
    }
    if (r.frames.length > 1) out.push({ type: 'note', level: 'info', text: T('note.ingress') });
    if (r.pairs.length) {
      out.push({
        type: 'table',
        label: T('label.pairs'),
        columns: [T('col.request'), T('col.reply'), T('col.kind'), T('col.segment')],
        rows: r.pairs.map((p) => [
          r.frames[p.req]!.no,
          r.frames[p.rep]!.no,
          p.kind + (p.oriented ? '' : ` (${T('v.byOrder')})`),
          p.sameSegment ? T('v.yes') : T('v.no'),
        ]),
      });
    }
    if (r.deltas.length) {
      out.push({ type: 'note', level: 'info', text: T('note.deltaLever') });
      out.push({
        type: 'table',
        label: T('label.delta'),
        columns: [T('col.pair'), 'ck(req)', 'ck(reply)', 'Δ', T('col.expected'), T('col.verdict')],
        rows: deltaRows(r),
      });
    } else if (r.structs.some((s) => s.l4?.kind === 'icmpv6' || s.l4?.kind === 'icmp')) {
      out.push({ type: 'note', level: 'info', text: T('note.deltaPropose') });
    }
    const emb: (string | number)[][] = [];
    r.frames.forEach((f, i) => {
      for (const e of embedded(r, i)) {
        const a = Array.from(f.bytes.subarray(e.addr, e.addr + 16), (b) =>
          b.toString(16).padStart(2, '0'),
        );
        const groups: string[] = [];
        for (let j = 0; j < 16; j += 2) groups.push(a[j]! + a[j + 1]!);
        emb.push([f.no, groups.join(':'), e.label, e.v4]);
      }
    });
    if (emb.length) {
      out.push({
        type: 'table',
        label: T('label.embedded'),
        columns: [T('col.frame'), T('col.address'), T('col.kind'), 'IPv4'],
        rows: emb,
      });
    }
    out.push({
      type: 'text',
      label: T('label.trace'),
      value: r.trace.map((t, i) => `${i + 1}. ${t}`).join('\n'),
    });
    r.frames.forEach((_, i) => out.push(...frameTables(r, i)));
    if (masked)
      out.push({
        type: 'text',
        label: T('label.rebuiltHex'),
        value: r.frames.map(frameHex).join('\n\n'),
      });
    if (wantWriteup) {
      out.push({ type: 'text', label: T('label.writeup'), value: writeup(r, cand, inputHex) });
    }
    return out;
  },
});
