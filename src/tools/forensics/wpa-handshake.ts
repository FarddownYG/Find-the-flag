import { defineTool } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { looksLikeCapture } from './_pcap-read';
import { extractWpa } from './_wpa';

const T = toolT('wpa-handshake');

export default defineTool({
  id: 'wpa-handshake',
  name: 'WPA handshake → hashcat (22000)',
  category: 'forensics',
  description:
    'A Wi-Fi capture (802.11 .pcap / .pcapng): pull the WPA/WPA2 4-way handshake and PMKID into the hashcat 22000 (hc22000) line to crack the passphrase offline with a wordlist.',
  tags: [
    'wpa',
    'wpa2',
    'handshake',
    'eapol',
    '4-way handshake',
    'pmkid',
    'hc22000',
    'hashcat',
    'hashcat 22000',
    '22000',
    '802.11',
    'wifi',
    'wi-fi',
    'aircrack',
    'hcxpcapngtool',
    'pcap',
    'pcapng',
    'wpa handshake',
    'cle wifi',
  ],
  input: 'bytes',
  placeholder:
    'Drop an 802.11 .pcap / .pcapng capture (radiotap or raw 802.11, with the 4-way handshake)',
  examples: [
    {
      label: 'WPA2 4-way handshake',
      input: { sample: 'wpa-handshake.pcap' },
      expect: 'WPA*02*',
    },
    {
      label: 'PMKID (message 1)',
      input: { sample: 'wpa-pmkid.pcap' },
      expect: 'WPA*01*',
    },
  ],
  detect({ bytes }) {
    if (!looksLikeCapture(bytes)) return null;
    try {
      const r = extractWpa(bytes);
      if (r.lines.length) return { score: 0.97, reason: T('detect.handshake') };
    } catch {
      return null;
    }
    return null;
  },
  run({ bytes }) {
    if (!bytes.length) throw new ToolError(T('error.empty'));
    if (!looksLikeCapture(bytes)) throw new ToolError(T('error.notCapture'));
    const r = extractWpa(bytes);
    if (r.notWlan) throw new ToolError(T('error.notWlan'));
    const out: Output[] = [];
    out.push({
      type: 'note',
      level: r.lines.length ? 'success' : 'warn',
      text: T('note.summary', { networks: r.networks.length, lines: r.lines.length }),
    });
    if (r.networks.length) {
      out.push({
        type: 'table',
        label: T('label.networks'),
        columns: [T('col.bssid'), T('col.essid')],
        rows: r.networks.map((n) => [n.bssid, n.essid]),
      });
    }
    if (r.messages.length) {
      out.push({
        type: 'table',
        label: T('label.messages'),
        columns: [T('col.ap'), T('col.sta'), T('col.seen')],
        rows: r.messages.map((m) => [m.ap, m.sta, m.seen.map((n) => `M${n}`).join(' ') || '—']),
      });
    }
    if (r.lines.length) {
      for (const l of r.lines) {
        out.push({
          type: 'note',
          level: 'info',
          text: T('note.line', {
            kind: l.kind,
            essid: l.essid,
            bssid: l.bssid,
            pair: l.pair || '—',
          }),
        });
      }
      const text = r.lines.map((l) => l.line).join('\n') + '\n';
      out.push({ type: 'text', label: T('label.hc22000'), value: text });
      out.push({
        type: 'files',
        label: T('label.file'),
        files: [
          {
            name: 'handshake.hc22000',
            data: new TextEncoder().encode(text),
            note: T('note.crack'),
          },
        ],
      });
    }
    for (const p of r.problems) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T(`problem.${p.text}`, { essid: p.essid, bssid: p.bssid }),
      });
    }
    if (!r.lines.length && !r.problems.length)
      out.push({ type: 'note', level: 'warn', text: T('note.none') });
    return out;
  },
});
