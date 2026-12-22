import { defineTool } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import {
  formatMac,
  loadOuiTable,
  lookupOui,
  macBits,
  parseMac,
  type OuiEntry,
  type OuiTable,
  type ParsedMac,
} from './_oui';

const T = toolT('oui-lookup');
const MAX_LINES = 500;

/** Pull every MAC / OUI out of one line: whole line first, then token by token (drops `key=`). */
function macsOfLine(line: string): ParsedMac[] {
  const whole = parseMac(line.trim());
  if (whole) return [whole];
  const out: ParsedMac[] = [];
  for (const tok of line.split(/[\s,;|]+/)) {
    if (!tok) continue;
    const cand = tok.includes('=') ? tok.slice(tok.lastIndexOf('=') + 1) : tok;
    const m = parseMac(cand);
    if (m) out.push(m);
  }
  // Next to a full address, three pairs are a time or a date ("12:34:56"), not an OUI.
  return out.some((m) => m.full) ? out.filter((m) => m.full) : out;
}

function flagsText(mac: ParsedMac): string {
  const b = macBits(mac);
  if (b.broadcast) return T('val.broadcast');
  const parts = [b.multicast ? T('val.multicast') : T('val.unicast')];
  parts.push(b.local ? T('val.local') : T('val.global'));
  return parts.join(', ');
}

/** The vendor string shown in a cell / value: the org name, or a reason there is none. */
function vendorText(mac: ParsedMac, hit: OuiEntry | null): string {
  if (hit) return hit.long;
  const b = macBits(mac);
  if (b.broadcast) return T('val.unregistered');
  if (b.local) return T('val.localNote');
  if (b.multicast) return T('val.multicastNote');
  return T('val.unregistered');
}

function detailBlock(mac: ParsedMac, hit: OuiEntry | null): Output {
  const b = macBits(mac);
  const entries: [string, string][] = [
    [T('kv.mac'), formatMac(mac)],
    [T('kv.oui'), mac.hex12.slice(0, 6).replace(/(..)(..)(..)/, '$1:$2:$3')],
    [T('kv.vendor'), hit ? hit.short : '—'],
    [T('kv.org'), vendorText(mac, hit)],
    [
      T('kv.cast'),
      b.broadcast ? T('val.broadcast') : b.multicast ? T('val.multicast') : T('val.unicast'),
    ],
    [T('kv.admin'), b.local ? T('val.local') : T('val.global')],
  ];
  if (hit && hit.bits !== 24) entries.push([T('kv.block'), `/${hit.bits}`]);
  return { type: 'kv', label: formatMac(mac), entries };
}

function render(macs: ParsedMac[], table: OuiTable): Output[] {
  if (macs.length === 1) {
    const m = macs[0]!;
    return [detailBlock(m, lookupOui(m, table))];
  }
  const rows = macs.map((m) => {
    const hit = lookupOui(m, table);
    return [
      formatMac(m),
      m.hex12.slice(0, 6).replace(/(..)(..)(..)/, '$1:$2:$3'),
      hit ? hit.short : '—',
      vendorText(m, hit),
      flagsText(m),
    ];
  });
  return [
    {
      type: 'table',
      columns: [T('col.input'), T('col.oui'), T('col.vendor'), T('col.org'), T('col.notes')],
      rows,
    },
  ];
}

const MAC_HINT =
  /[0-9a-f]{2}[:-][0-9a-f]{2}[:-][0-9a-f]{2}|(?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/i;

export default defineTool({
  id: 'oui-lookup',
  name: 'MAC address / OUI lookup',
  category: 'forensics',
  description:
    'Identify the vendor behind a MAC address from the offline IEEE OUI registry, and read its multicast / locally-administered bits. Accepts many MACs at once.',
  tags: [
    'mac address',
    'adresse mac',
    'oui',
    'vendor lookup',
    'fabricant',
    'ieee',
    'manuf',
    'macchanger',
    'ethernet address',
    'bssid',
    'locally administered',
    'multicast',
  ],
  input: 'text',
  placeholder: '00:1b:63:84:45:e6\n08:00:27:12:34:56\n00-00-0c-aa-bb-cc\nffff.ffff.ffff',
  examples: [
    { label: 'A vendor MAC', input: '00:00:0c:12:34:56', expect: 'Cisco' },
    { label: 'VirtualBox host-only NIC', input: '08:00:27:ab:cd:ef', expect: 'Cadmus' },
    { label: 'Broadcast address', input: 'ff:ff:ff:ff:ff:ff', expect: 'Broadcast' },
    { label: 'An OUI on its own', input: '001b63', expect: 'Apple' },
  ],
  detect({ text }) {
    if (text === null) return null;
    const t = text.trim();
    if (t === '' || t.length > 4000) return null;
    if (!MAC_HINT.test(t) && !/^[0-9a-f]{12}$/i.test(t)) return null;
    // Only claim it when at least one line really is a MAC.
    const first = t.split(/\r?\n/)[0] ?? '';
    return macsOfLine(first).length > 0 ? { score: 0.7, reason: T('detect.mac') } : null;
  },
  async run(input) {
    const lines = input
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '');
    if (lines.length === 0) throw new ToolError(T('error.empty'));
    if (lines.length > MAX_LINES)
      throw new ToolError(T('error.tooMany', { n: lines.length, max: MAX_LINES }));
    const macs: ParsedMac[] = [];
    for (const line of lines) macs.push(...macsOfLine(line));
    if (macs.length === 0) throw new ToolError(T('error.none'));
    const table = await loadOuiTable();
    return render(macs, table);
  },
});
