import { defineTool } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import {
  classOf,
  compress6,
  embeddedV4,
  expand6,
  maskOf,
  MAX_LINES,
  parseLine,
  type Parsed4,
  type Parsed6,
  typeV4,
  typeV6,
  v4ToString,
} from './_ip';

const T = toolT('ip-calc');
const ALL_ONES_128 = (1n << 128n) - 1n;

/** 32 bits as dotted octets, with " | " where the network part ends and the host part starts. */
function binaryV4(a: number, prefix: number): string {
  const bits = (a >>> 0).toString(2).padStart(32, '0');
  let out = '';
  for (let i = 0; i < 32; i++) {
    if (i > 0 && i === prefix) out += ' | ';
    else if (i > 0 && i % 8 === 0) out += '.';
    out += bits[i];
  }
  return out;
}

function describeV4(p: Parsed4): Output {
  const mask = maskOf(p.prefix);
  const network = (p.addr & mask) >>> 0;
  const broadcast = (network | ~mask) >>> 0;
  const total = 2 ** (32 - p.prefix);
  let first: number;
  let last: number;
  let usable: number;
  if (p.prefix <= 30) {
    first = network + 1;
    last = broadcast - 1;
    usable = total - 2;
  } else if (p.prefix === 31) {
    first = network;
    last = broadcast;
    usable = 2;
  } else {
    first = p.addr;
    last = p.addr;
    usable = 1;
  }
  const octets = [p.addr >>> 24, (p.addr >>> 16) & 255, (p.addr >>> 8) & 255, p.addr & 255];
  const note31 = p.prefix === 31 ? T('note.p2p') : p.prefix === 32 ? T('note.single') : '';
  const entries: [string, string][] = [
    [T('kv.address'), v4ToString(p.addr)],
    [T('kv.network'), `${v4ToString(network)}/${p.prefix}`],
    [T('kv.netmask'), v4ToString(mask)],
    [T('kv.wildcard'), v4ToString(~mask >>> 0)],
    [T('kv.prefix'), `/${p.prefix}`],
    [T('kv.broadcast'), v4ToString(broadcast)],
    [T('kv.firstHost'), v4ToString(first)],
    [T('kv.lastHost'), v4ToString(last)],
    [T('kv.usable'), note31 ? `${usable} (${note31})` : String(usable)],
    [T('kv.total'), String(total)],
    [T('kv.class'), classOf(p.addr)],
    [T('kv.type'), typeV4(p.addr)],
    [T('kv.integer'), String(p.addr)],
    [T('kv.hex'), `0x${p.addr.toString(16).padStart(8, '0')}`],
    [T('kv.binary'), binaryV4(p.addr, p.prefix)],
    [T('kv.octal'), octets.map((o) => `0${o.toString(8)}`).join('.')],
    [
      T('kv.mapped'),
      `::ffff:${octets.join('.')} (::ffff:${(p.addr >>> 16).toString(16)}:${(p.addr & 0xffff).toString(16)})`,
    ],
    [T('kv.ptr'), `${octets.slice().reverse().join('.')}.in-addr.arpa`],
  ];
  return { type: 'kv', entries };
}

function ptr6(a: bigint): string {
  const nibbles = a.toString(16).padStart(32, '0').split('').reverse();
  return `${nibbles.join('.')}.ip6.arpa`;
}

function describeV6(p: Parsed6): Output {
  const hostBits = BigInt(128 - p.prefix);
  const hostMask = (1n << hostBits) - 1n;
  const network = p.addr & (ALL_ONES_128 ^ hostMask);
  const last = network | hostMask;
  const total = 1n << hostBits;
  const entries: [string, string][] = [
    [T('kv.expanded'), expand6(p.addr)],
    [T('kv.compressed'), compress6(p.addr)],
    [T('kv.network'), `${compress6(network)}/${p.prefix}`],
    [T('kv.prefix'), `/${p.prefix}`],
    [T('kv.firstAddress'), compress6(network)],
    [T('kv.lastAddress'), compress6(last)],
    [T('kv.total'), `${total} (2^${128 - p.prefix})`],
    [T('kv.type'), typeV6(p.addr)],
  ];
  for (const e of embeddedV4(p.addr)) entries.push([e.label, v4ToString(e.v4)]);
  entries.push(
    [T('kv.ptr'), ptr6(p.addr)],
    [T('kv.integer'), p.addr.toString()],
    [T('kv.hex'), `0x${p.addr.toString(16).padStart(32, '0')}`],
  );
  return { type: 'kv', entries };
}

/** The whole text is one address: only dotted IPv4 and IPv6 are claimed, never bare numbers or hex. */
function detectOne(text: string): { score: number } | null {
  const t = text.trim();
  if (/[\r\n]/.test(t) || t === '' || t.length > 80) return null;
  const dotted =
    /^\d{1,3}(\.\d{1,3}){3}(\s*\/\s*\d{1,2}|[ \t]+\d{1,3}(\.\d{1,3}){3}|\s*\/\s*\d{1,3}(\.\d{1,3}){3})?$/;
  if (dotted.test(t)) {
    try {
      const p = parseLine(t, 1);
      return { score: p.implicit ? 0.5 : 0.75 };
    } catch (e) {
      if (e instanceof ToolError) return null;
      throw e;
    }
  }
  if ((t.match(/:/g) ?? []).length >= 2 && /^[0-9a-f:.]+(%\w+)?(\/\d{1,3})?$/i.test(t)) {
    try {
      const p = parseLine(t, 1);
      return { score: p.implicit ? 0.5 : 0.75 };
    } catch (e) {
      if (e instanceof ToolError) return null;
      throw e;
    }
  }
  return null;
}

export default defineTool({
  id: 'ip-calc',
  name: 'IP / subnet calculator',
  category: 'misc',
  description:
    'IPv4 / IPv6 subnet calculator and address converter: network, mask, broadcast, ranges, integer / hex / binary forms, PTR.',
  tags: [
    'subnet calculator',
    'calculateur de sous-réseau',
    'cidr',
    'netmask',
    'masque',
    'ip calculator',
    'ipcalc',
    'sipcalc',
    'broadcast',
    'wildcard',
    'ipv6',
    'ip to decimal',
    'ip to hex',
    'ip to binary',
    'in-addr.arpa',
    'ptr',
  ],
  input: 'text',
  placeholder: '192.168.1.10/24\n10.0.0.1 255.255.0.0\n2001:db8::1/64\n3232235786',
  examples: [
    { label: 'IPv4 with a prefix', input: '192.168.1.10/24', expect: '192.168.1.255' },
    { label: 'IPv4 with a netmask', input: '10.0.0.1 255.255.0.0', expect: '10.0.0.0/16' },
    { label: 'IPv6 expanded form', input: '2001:db8:0:0:0:0:0:1/64', expect: '2001:db8::1' },
    { label: 'IPv4 as an integer', input: '3232235786', expect: '192.168.1.10' },
  ],
  detect({ text }) {
    if (text === null) return null;
    const hit = detectOne(text);
    return hit ? { score: hit.score, reason: T('detect.address') } : null;
  },
  run(input) {
    const lines = input
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '');
    if (lines.length === 0) throw new ToolError(T('error.empty'));
    if (lines.length > MAX_LINES)
      throw new ToolError(T('error.tooMany', { n: lines.length, max: MAX_LINES }));
    const out: Output[] = [];
    lines.forEach((line, i) => {
      const p = parseLine(line, i + 1);
      const block = p.family === 4 ? describeV4(p) : describeV6(p);
      out.push({ ...block, label: line } as Output);
    });
    return out;
  },
});
