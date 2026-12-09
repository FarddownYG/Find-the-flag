import { defineTool } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { extractNtlm } from './_ntlm';
import { looksLikeCapture } from './_pcap-read';

const T = toolT('ntlm-hashes');

export default defineTool({
  id: 'ntlm-hashes',
  name: 'NTLM hashes → hashcat (NetNTLMv1/v2)',
  category: 'forensics',
  description:
    'A capture with Windows authentication (SMB, HTTP, LDAP): pull the NTLMSSP challenge/response into the hashcat NetNTLMv2 (5600) or NetNTLMv1 (5500) line to crack the password with a wordlist.',
  tags: [
    'ntlm',
    'ntlmssp',
    'netntlm',
    'netntlmv2',
    'netntlmv1',
    'net-ntlmv2',
    'ntlmv2',
    'smb',
    'smb2',
    'http ntlm',
    'responder',
    'hashcat',
    '5600',
    '5500',
    'challenge response',
    'windows authentication',
    'pcap',
    'pcapng',
  ],
  input: 'bytes',
  placeholder: 'Drop a .pcap / .pcapng capture with an NTLM authentication (SMB, HTTP, LDAP)',
  examples: [
    {
      label: 'NetNTLMv2 over SMB',
      input: { sample: 'ntlm-smb.pcap' },
      expect: '::CORP:',
    },
  ],
  detect({ bytes }) {
    if (!looksLikeCapture(bytes)) return null;
    try {
      const r = extractNtlm(bytes);
      if (r.lines.length) return { score: 0.96, reason: T('detect.ntlm') };
    } catch {
      return null;
    }
    return null;
  },
  run({ bytes }) {
    if (!bytes.length) throw new ToolError(T('error.empty'));
    if (!looksLikeCapture(bytes)) throw new ToolError(T('error.notCapture'));
    const r = extractNtlm(bytes);
    const out: Output[] = [];
    out.push({
      type: 'note',
      level: r.lines.length ? 'success' : 'warn',
      text: T('note.summary', {
        lines: r.lines.length,
        challenge: r.counts.challenge,
        authenticate: r.counts.authenticate,
      }),
    });
    if (r.lines.length) {
      out.push({
        type: 'table',
        label: T('label.creds'),
        columns: [T('col.user'), T('col.domain'), T('col.kind'), T('col.mode'), T('col.stream')],
        rows: r.lines.map((l) => [l.user || '—', l.domain || '—', l.kind, l.mode, l.stream]),
      });
      for (const kind of ['NetNTLMv2', 'NetNTLMv1'] as const) {
        const group = r.lines.filter((l) => l.kind === kind);
        if (!group.length) continue;
        const text = group.map((l) => l.line).join('\n') + '\n';
        const mode = group[0]!.mode;
        out.push({ type: 'text', label: T('label.lines', { kind, mode }), value: text });
        out.push({
          type: 'files',
          label: T('label.file', { kind }),
          files: [
            {
              name: `${kind.toLowerCase()}.txt`,
              data: new TextEncoder().encode(text),
              note: T('note.crack', { mode }),
            },
          ],
        });
      }
    }
    for (const p of r.problems) {
      out.push({ type: 'note', level: 'warn', text: T(`problem.${p.text}`, { stream: p.stream }) });
    }
    if (!r.lines.length && !r.problems.length)
      out.push({ type: 'note', level: 'warn', text: T('note.none') });
    return out;
  },
});
