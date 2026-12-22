/**
 * Kerberos hash extractor. Point it at a capture (pcap / pcapng) and it pulls out every crackable
 * Kerberos exchange — AS-REQ pre-auth timestamps (krb5pa), AS-REP roasting (krb5asrep) and
 * Kerberoasting tickets (krb5tgs) — formats each one exactly as hashcat and John expect, maps it
 * to the right mode, and writes the command to crack it on a GPU.
 *
 * It does not pretend to crack in bulk: a short built-in wordlist (plus one you supply) catches a
 * weak AS-REQ password right here, verified by decrypting the timestamp. Everything else is
 * exported as the exact hashcat/John command and a hash file for a GPU.
 */
import { bool, defineTool, wordlist as wordlistOpt } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { buildWriteup, codeBlock, mdTable } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { utf8Encode } from '../../lib/bytes';
import { analyze } from './_pcap-analyze';
import { decodeKdcReq, kerberosApp, KRB_AP, PA_ENC_TIMESTAMP } from './_krb5-asn1';
import { ETYPE_NAME, extractKerberos, type KrbFinding, type KrbKind } from './_krb5';
import { crackKrb5pa } from './_krb5-crack';
import { looksLikeCapture } from './_pcap-read';

const T = toolT('kerberos-extract');

const KIND_LABEL: Record<KrbKind, string> = {
  krb5pa: 'AS-REQ pre-auth (krb5pa)',
  krb5asrep: 'AS-REP roast (krb5asrep)',
  krb5tgs: 'Kerberoast (krb5tgs)',
};

/** The exact GPU commands for one hash. */
function commands(f: KrbFinding): string {
  const hc = `hashcat -m ${f.mode} hash.txt rockyou.txt`;
  const file = f.johnHash === f.hash ? 'hash.txt' : 'john.txt';
  const jtr = `john --format=${f.john} ${file} --wordlist=rockyou.txt`;
  return `${hc}\n${jtr}`;
}

function principal(f: KrbFinding): string {
  if (f.kind === 'krb5tgs') return f.spn || f.user;
  return f.realm ? `${f.user}@${f.realm}` : f.user;
}

/** When nothing crackable is found, explain exactly what was looked at (never a bare "nothing"). */
function diagnostics(bytes: Uint8Array): Output[] {
  const { pkts } = analyze(bytes);
  const onPort = pkts.filter(
    (p) => !p.bad && p.transport && p.transport !== 'icmp' && (p.sport === 88 || p.dport === 88),
  );
  const seen = new Map<number, number>();
  for (const p of onPort) {
    let der = p.payload;
    if (p.transport === 'tcp' && der.length > 4) der = der.subarray(4);
    const app = kerberosApp(der);
    if (app !== null) seen.set(app, (seen.get(app) ?? 0) + 1);
  }
  const names: Record<number, string> = {
    [KRB_AP.AS_REQ]: 'AS-REQ',
    [KRB_AP.AS_REP]: 'AS-REP',
    [KRB_AP.TGS_REQ]: 'TGS-REQ',
    [KRB_AP.TGS_REP]: 'TGS-REP',
    [KRB_AP.KRB_ERROR]: 'KRB-ERROR',
  };
  // Did any AS-REQ carry a pre-auth timestamp at all?
  let preauth = 0;
  for (const p of onPort) {
    let der = p.payload;
    if (p.transport === 'tcp' && der.length > 4) der = der.subarray(4);
    if (kerberosApp(der) !== KRB_AP.AS_REQ) continue;
    try {
      if (decodeKdcReq(der, KRB_AP.AS_REQ).padata.some((x) => x.type === PA_ENC_TIMESTAMP))
        preauth++;
    } catch {
      // not a decodable AS-REQ
    }
  }
  const msgLine =
    [...seen.entries()].map(([a, n]) => `${names[a] ?? `app ${a}`}×${n}`).join(', ') || T('none');
  return [
    {
      type: 'kv',
      label: T('nothing.label'),
      entries: [
        [T('nothing.port88'), String(onPort.length)],
        [T('nothing.messages'), msgLine],
        [T('nothing.preauth'), String(preauth)],
      ],
    },
    { type: 'text', label: T('nothing.why'), value: T('nothing.hint') },
  ];
}

export default defineTool({
  id: 'kerberos-extract',
  name: 'Kerberos hash extractor',
  category: 'forensics',
  description:
    'Pull crackable Kerberos hashes out of a capture: AS-REQ pre-auth (krb5pa), AS-REP roast (krb5asrep) and Kerberoast (krb5tgs). Formats each for hashcat and John with the right mode, and exports the command to crack it on a GPU.',
  tags: [
    'kerberos',
    'krb5pa',
    'krb5tgs',
    'krb5asrep',
    'kerberoast',
    'asreproast',
    'as-req',
    'pre-auth',
    'pcap',
    'hashcat',
    'john',
    'pa-enc-timestamp',
  ],
  input: 'bytes',
  placeholder: 'Drop a capture with Kerberos traffic (port 88)',
  options: {
    crack: bool('Try a short wordlist on AS-REQ pre-auth', true, {
      hint: 'Verifies each guess by decrypting the pre-auth timestamp — only a weak password is found here. Use the exported command for a real GPU run.',
    }),
    wordlist: wordlistOpt('Wordlist (optional)', {
      hint: 'Streamed from disk, any size (rockyou.txt, .gz ok); the built-in list is tried first.',
    }),
  },
  examples: [
    {
      label: 'AS-REQ pre-auth timestamp → krb5pa',
      input: { sample: 'kerberos-as-req.pcap' },
      expect: 'hashcat -m 19900',
    },
    {
      label: 'Kerberoast and AS-REP roast tickets',
      input: { sample: 'kerberos-roast.pcap' },
      expect: 'krb5tgs',
    },
  ],
  async run({ bytes }, { crack, wordlist }): Promise<Output[]> {
    if (bytes.length === 0) throw new ToolError(T('error.empty'));
    if (!looksLikeCapture(bytes)) throw new ToolError(T('error.notCapture'));

    const capture = analyze(bytes);
    const findings = extractKerberos(capture.pkts, capture.streams);
    if (findings.length === 0) return diagnostics(bytes);

    const out: Output[] = [];
    out.push({
      type: 'table',
      label: T('summary', { n: findings.length }),
      columns: [
        T('col.packet'),
        T('col.type'),
        T('col.enc'),
        T('col.mode'),
        T('col.john'),
        T('col.principal'),
      ],
      rows: findings.map((f) => [
        f.packet,
        KIND_LABEL[f.kind],
        ETYPE_NAME[f.etype] ?? String(f.etype),
        f.mode,
        f.john,
        principal(f),
      ]),
    });

    for (const f of findings) {
      out.push({ type: 'text', label: `${KIND_LABEL[f.kind]} — ${principal(f)}`, value: f.hash });
      if (f.johnHash !== f.hash)
        out.push({ type: 'text', label: `John (${f.john})`, value: f.johnHash });
      out.push({ type: 'text', label: T('gpu', { mode: f.mode }), value: commands(f) });
      if (f.kind === 'krb5tgs' && f.etype !== 23)
        out.push({
          type: 'note',
          level: 'warn',
          text: T('note.aesSalt', { user: f.user, spn: f.spn, realm: f.realm.toUpperCase() }),
        });
    }

    // In-browser crack of weak AS-REQ pre-auth passwords (krb5pa only; verified by decryption).
    if (crack) {
      const paFindings = findings.filter((f) => f.kind === 'krb5pa');
      for (const f of paFindings) {
        const r = await crackKrb5pa(f, wordlist);
        if (r.password !== null) {
          const entries: [string, string][] = [
            [T('crack.pw'), r.password],
            [T('crack.principal'), principal(f)],
            [T('crack.speed'), T('crack.speedVal', { tried: r.tried, ms: r.ms })],
          ];
          if (r.timestamp !== null) {
            const when = new Date(r.timestamp * 1000).toISOString().replace('.000Z', 'Z');
            const frame = new Date(f.time * 1000).toISOString().replace('.000Z', 'Z');
            entries.push([T('crack.ts'), when]);
            entries.push([T('crack.frameTime'), frame]);
            entries.push([
              T('crack.proof'),
              r.frameMatch ? T('crack.proofOk') : T('crack.proofSkew'),
            ]);
          }
          out.push({ type: 'kv', label: T('crack.found', { principal: principal(f) }), entries });
        } else {
          out.push({
            type: 'text',
            label: T('crack.miss', { principal: principal(f) }),
            value: T('crack.missBody', { tried: r.tried }),
          });
        }
      }
    }

    // A single hash file plus a step-by-step writeup, ready to download.
    const hashesTxt = `${findings.map((f) => f.hash).join('\n')}\n`;
    const johnTxt = `${findings.map((f) => f.johnHash).join('\n')}\n`;
    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: mdTable(
            [T('col.type'), T('col.enc'), T('col.mode'), T('col.john'), T('col.principal')],
            findings.map((f) => [
              KIND_LABEL[f.kind],
              ETYPE_NAME[f.etype] ?? String(f.etype),
              String(f.mode),
              f.john,
              principal(f),
            ]),
          ),
        },
        { heading: T('wu.hashes'), body: codeBlock('', hashesTxt.trim()) },
        {
          heading: T('wu.crack'),
          body: `${T('wu.crackBody')}\n\n${codeBlock(
            'sh',
            findings.map((f) => `hashcat -m ${f.mode} hash.txt rockyou.txt`).join('\n'),
          )}`,
        },
      ],
      { title: T('wu.title') },
    );

    out.push({
      type: 'files',
      label: T('files'),
      files: [
        { name: 'hash.txt', data: utf8Encode(hashesTxt), note: T('file.hash') },
        ...(johnTxt === hashesTxt
          ? []
          : [{ name: 'john.txt', data: utf8Encode(johnTxt), note: 'John the Ripper' }]),
        { name: 'kerberos-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});
