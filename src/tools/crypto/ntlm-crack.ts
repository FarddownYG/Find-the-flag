/**
 * LM / NTLM cracker for Windows password dumps (pwdump / SAM: `user:rid:LM:NT:::`, or a bare
 * 32-hex hash). It identifies each hash, maps it to the hashcat mode (NTLM 1000, LM 3000) and John
 * format, exports the command and hash file, and cracks weak NT hashes in the browser with a short
 * wordlist — NT is MD4(UTF-16LE(password)), so a guess is confirmed by recomputing it. LM is
 * identified and exported (the empty-LM sentinel is flagged).
 */
import { createMD4 } from 'hash-wasm';
import { bool, defineTool, wordlist as wordlistOpt } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { buildWriteup, codeBlock, mdTable } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { toHex, utf8Encode } from '../../lib/bytes';
import { COMMON_PASSWORDS } from '../forensics/_passwords';
import { crackWordlist } from '../../core/wordlist';
import { pageCaller, reportProgress } from '../../core/page-bridge';
import type { WordlistProgress } from '../../core/wordlist';

const T = toolT('ntlm-crack');

/** The "no LM hash stored" sentinel. */
const EMPTY_LM = 'aad3b435b51404eeaad3b435b51404ee';

interface Entry {
  user: string;
  lm: string | null;
  nt: string;
}

const isHash = (s: string) => /^[0-9a-fA-F]{32}$/.test(s);

/** Parse pwdump/SAM lines or bare NT hashes into { user, lm, nt }. */
function parse(text: string): Entry[] {
  const out: Entry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.includes(':')) {
      const f = line.split(':');
      // pwdump: user:rid:lm:nt:::  — or user:nt
      if (f.length >= 4 && isHash(f[2] ?? '') && isHash(f[3] ?? '')) {
        out.push({
          user: f[0] ?? '',
          lm: (f[2] ?? '').toLowerCase(),
          nt: (f[3] ?? '').toLowerCase(),
        });
        continue;
      }
      // Older dumpers print "NO PASSWORD*****" instead of the empty LM hash.
      if (f.length >= 4 && /^NO PASSWORD/i.test(f[2] ?? '') && isHash(f[3] ?? '')) {
        out.push({ user: f[0] ?? '', lm: null, nt: (f[3] ?? '').toLowerCase() });
        continue;
      }
      const last = f[f.length - 1] ?? '';
      if (isHash(last)) out.push({ user: f[0] ?? '', lm: null, nt: last.toLowerCase() });
    } else if (isHash(line)) {
      out.push({ user: '', lm: null, nt: line.toLowerCase() });
    }
  }
  return out;
}

const utf16le = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = (c >> 8) & 0xff;
  }
  return out;
};

/** Built-in candidates tried before the streamed wordlist: the account names, then common passwords. */
function* builtinWords(users: string[]): Generator<string> {
  for (const u of users) if (u) yield u;
  for (const w of COMMON_PASSWORDS) yield w;
}

const onProgress = pageCaller()
  ? (p: WordlistProgress) =>
      reportProgress({
        bytesRead: p.bytesRead,
        bytesTotal: p.bytesTotal,
        tested: p.tested,
        elapsed: p.elapsed,
      })
  : undefined;

export default defineTool({
  id: 'ntlm-crack',
  name: 'LM / NTLM cracker',
  category: 'crypto',
  description:
    'Read a Windows pwdump/SAM dump (user:rid:LM:NT:::) or a bare NT hash: identify LM (hashcat 3000) and NTLM (1000), export the command and hash file, and crack weak NT hashes in the browser with a short wordlist (NT = MD4 of the UTF-16LE password).',
  tags: [
    'ntlm',
    'lm',
    'pwdump',
    'sam',
    'secretsdump',
    'windows',
    'nthash',
    'mscash',
    'hashcat',
    'john',
    'md4',
  ],
  input: 'text',
  placeholder:
    'Administrator:500:aad3b435b51404eeaad3b435b51404ee:8846f7eaee8fb117ad06bdd830b7586c:::',
  live: false,
  options: {
    crack: bool('Try a short wordlist on NT hashes', true, {
      hint: 'Recomputes MD4(UTF-16LE(guess)) for each candidate — only weak NT passwords are found here. LM is export-only.',
    }),
    wordlist: wordlistOpt('Wordlist (optional)', {
      hint: 'Streamed from disk, any size (rockyou.txt, .gz ok); the built-in list is tried first.',
    }),
  },
  examples: [
    {
      label: 'A pwdump line: NT cracked, empty LM flagged',
      input:
        'Administrator:500:aad3b435b51404eeaad3b435b51404ee:8846f7eaee8fb117ad06bdd830b7586c:::',
      expect: 'password',
    },
    {
      label: 'A bare NT hash exports the hashcat command',
      input: 'b4b9b02e6f09a9bd760f388b67351e2b',
      options: { crack: false },
      expect: 'hashcat -m 1000',
    },
  ],
  async run(text, { crack, wordlist }): Promise<Output[]> {
    const entries = parse(text);
    if (entries.length === 0) throw new ToolError(T('error.none'));

    const lms = entries.flatMap((e) => (e.lm && e.lm !== EMPTY_LM ? [e.lm] : []));
    const out: Output[] = [];
    out.push({
      type: 'table',
      label: T('summary', { n: entries.length }),
      columns: [T('col.user'), T('col.nt'), T('col.lm')],
      rows: entries.map((e) => [
        e.user || '—',
        e.nt,
        e.lm === null ? '—' : e.lm === EMPTY_LM ? T('lm.empty') : e.lm,
      ]),
    });

    out.push({
      type: 'text',
      label: T('gpu'),
      value: `hashcat -m 1000 nt.txt rockyou.txt\njohn --format=nt nt.txt --wordlist=rockyou.txt${
        lms.length ? '\nhashcat -m 3000 lm.txt rockyou.txt' : ''
      }`,
    });

    if (crack) {
      const h = await createMD4();
      const md4 = (b: Uint8Array) => {
        h.init();
        h.update(b);
        return h.digest('binary');
      };
      const targets = entries.map((e) => ({ ...e, pw: null as string | null }));
      const test = (pw: string): boolean => {
        const nt = toHex(md4(utf16le(pw)));
        let all = true;
        for (const tgt of targets) {
          if (tgt.pw === null && tgt.nt === nt) tgt.pw = pw;
          if (tgt.pw === null) all = false;
        }
        return all;
      };
      const res = await crackWordlist(wordlist, test, {
        builtins: builtinWords(entries.map((e) => e.user)),
        onProgress,
      });
      for (const tgt of targets) {
        if (tgt.pw !== null) {
          out.push({
            type: 'kv',
            label: T('cracked', { user: tgt.user || tgt.nt.slice(0, 8) }),
            entries: [
              [T('col.user'), tgt.user || '—'],
              [T('crack.pw'), tgt.pw],
            ],
          });
        }
      }
      out.push({
        type: 'text',
        label: T('speed'),
        value: T('speed.val', { n: res.tested, ms: res.elapsed }),
      });
    }

    const ntTxt = `${entries.map((e) => e.nt).join('\n')}\n`;
    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: mdTable(
            [T('col.user'), T('col.nt'), T('col.lm')],
            entries.map((e) => [e.user || '—', e.nt, e.lm ?? '—']),
          ),
        },
        { heading: T('wu.hashes'), body: codeBlock('', ntTxt.trim()) },
        {
          heading: T('wu.crack'),
          body: `${T('wu.crackBody')}\n\n${codeBlock('sh', 'hashcat -m 1000 nt.txt rockyou.txt')}`,
        },
      ],
      { title: T('wu.title') },
    );
    out.push({
      type: 'files',
      label: T('files'),
      files: [
        { name: 'nt.txt', data: utf8Encode(ntTxt), note: T('file.nt') },
        ...(lms.length
          ? [{ name: 'lm.txt', data: utf8Encode(`${lms.join('\n')}\n`), note: T('file.lm') }]
          : []),
        { name: 'ntlm-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});
