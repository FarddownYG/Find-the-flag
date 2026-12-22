/**
 * /etc/shadow cracker. Paste a shadow file (or a single crypt hash) and it identifies each user's
 * hashing scheme, maps it to the right hashcat mode and John format, exports the command and hash
 * file for a GPU, and — for the pure-hash schemes md5crypt / sha256crypt / sha512crypt — tries a
 * short wordlist right here, verified by recomputing the hash (no false positives). bcrypt and
 * yescrypt are export-only (too slow and not implemented in the tab).
 */
import { bool, defineTool, wordlist as wordlistOpt } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { buildWriteup, codeBlock, mdTable } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { utf8Encode } from '../../lib/bytes';
import { COMMON_PASSWORDS } from '../forensics/_passwords';
import { crackWordlist, type WordlistProgress } from '../../core/wordlist';
import { pageCaller, reportProgress } from '../../core/page-bridge';
import { initCrypt3, matchesCrypt } from './_crypt3';

const T = toolT('shadow-crack');

interface Scheme {
  name: string;
  /** hashcat mode, or null when hashcat has none. */
  hc: string | null;
  john: string;
  /** Whether this tab can crack it (pure-hash crypt schemes only). */
  crackable: boolean;
}

const SCHEMES: Record<string, Scheme> = {
  '1': { name: 'md5crypt', hc: '500', john: 'md5crypt', crackable: true },
  apr1: { name: 'md5crypt (Apache apr1)', hc: '1600', john: 'md5crypt-long', crackable: false },
  '5': { name: 'sha256crypt', hc: '7400', john: 'sha256crypt', crackable: true },
  '6': { name: 'sha512crypt', hc: '1800', john: 'sha512crypt', crackable: true },
  '2a': { name: 'bcrypt', hc: '3200', john: 'bcrypt', crackable: false },
  '2b': { name: 'bcrypt', hc: '3200', john: 'bcrypt', crackable: false },
  '2y': { name: 'bcrypt', hc: '3200', john: 'bcrypt', crackable: false },
  y: { name: 'yescrypt', hc: null, john: 'yescrypt', crackable: false },
  '7': { name: 'scrypt', hc: null, john: 'scrypt', crackable: false },
};

interface Entry {
  user: string;
  hash: string;
  scheme: Scheme | null;
}

/** Pull the crypt hash and (optional) user name out of each shadow / colon line or bare hash. */
function parse(text: string): Entry[] {
  const out: Entry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let user = '';
    let hash = line;
    if (line.includes(':')) {
      const f = line.split(':');
      user = f[0] ?? '';
      hash = f[1] ?? '';
    }
    // A leading "!" (passwd -l) locks the account; the hash behind it is intact.
    hash = hash.replace(/^!+/, '');
    if (!hash.startsWith('$')) continue;
    const m = /^\$(apr1|2[aby]|[15672y])\$/.exec(hash);
    out.push({ user, hash, scheme: m ? (SCHEMES[m[1]!] ?? null) : null });
  }
  return out;
}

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

/** hash.txt keeps the `user:` prefix (John wants it); hashcat only skips it when told to. */
const hashcat = (s: Scheme, users: boolean): string =>
  `hashcat -m ${s.hc}${users ? ' --username' : ''} hash.txt rockyou.txt`;

const command = (s: Scheme, users: boolean): string =>
  s.hc
    ? `${hashcat(s, users)}\njohn --format=${s.john} hash.txt --wordlist=rockyou.txt`
    : `john --format=${s.john} hash.txt --wordlist=rockyou.txt`;

export default defineTool({
  id: 'shadow-crack',
  name: '/etc/shadow cracker',
  category: 'crypto',
  description:
    'Identify each user’s crypt scheme in an /etc/shadow file (md5crypt, sha256crypt, sha512crypt, bcrypt, yescrypt), map it to the hashcat mode and John format, export the GPU command, and crack weak md5crypt/sha256crypt/sha512crypt passwords with a short wordlist right here.',
  tags: [
    'shadow',
    'etc/shadow',
    'md5crypt',
    'sha256crypt',
    'sha512crypt',
    'bcrypt',
    'yescrypt',
    'crypt',
    'unshadow',
    'hashcat',
    'john',
  ],
  input: 'text',
  placeholder: 'root:$6$saltstring$svn8UoS…:19000:0:99999:7:::',
  live: false,
  options: {
    crack: bool('Try a short wordlist (weak passwords)', true, {
      hint: 'Tries a built-in common-password list against md5crypt/sha256crypt/sha512crypt only, verified by recomputing the hash.',
    }),
    wordlist: wordlistOpt('Wordlist (optional)', {
      hint: 'Streamed from disk, any size (rockyou.txt, .gz ok); the built-in list is tried first.',
    }),
  },
  examples: [
    {
      label: 'A weak sha512crypt password, cracked here',
      input:
        'victim:$6$ctfsalt1$FuvSfnSunnEm80ENVrHR0xw6vqjkgtAkZnKNqelA4saT1H3C.yADZ9bI/GKcgXe1VOdfHlnqcQL1wmc4cZouq/:19000:0:99999:7:::',
      expect: 'password',
    },
    {
      label: 'bcrypt is identified and exported (not cracked here)',
      input: '$2b$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW',
      options: { crack: false },
      expect: 'bcrypt',
    },
  ],
  detect({ text }) {
    // user:$6$salt$hash:19000:0:99999:7::: (or passwd's user:hash:uid:gid:...)
    return text &&
      /^[^:\s]+:\$(?:apr1|2[aby]|[15672y])\$[^:\s]+:\d*:\d*:/m.test(text.slice(0, 65536))
      ? { score: 0.95 }
      : null;
  },
  async run(text, { crack, wordlist }): Promise<Output[]> {
    const entries = parse(text);
    if (entries.length === 0) throw new ToolError(T('error.none'));

    const users = entries.some((e) => e.user !== '');
    const out: Output[] = [];
    out.push({
      type: 'table',
      label: T('summary', { n: entries.length }),
      columns: [T('col.user'), T('col.scheme'), T('col.mode'), T('col.john'), T('col.here')],
      rows: entries.map((e) => [
        e.user || '—',
        e.scheme ? e.scheme.name : T('unknown'),
        e.scheme?.hc ?? '—',
        e.scheme?.john ?? '—',
        e.scheme?.crackable ? T('yes') : T('export'),
      ]),
    });

    for (const e of entries) {
      if (e.scheme)
        out.push({
          type: 'text',
          label: `${e.user || e.scheme.name}`,
          value: command(e.scheme, users),
        });
    }

    if (crack) {
      const crackable = entries
        .filter((e) => e.scheme?.crackable)
        .map((e) => ({ ...e, pw: null as string | null }));
      if (crackable.length) {
        const c = await initCrypt3();
        // One pass over the wordlist cracks every entry at once (each has its own salt, so each
        // candidate is checked against each still-unsolved hash).
        const test = (pw: string, raw?: Uint8Array): boolean => {
          let all = true;
          for (const e of crackable) {
            if (e.pw === null && matchesCrypt(c, raw ?? pw, e.hash)) e.pw = pw;
            if (e.pw === null) all = false;
          }
          return all;
        };
        const res = await crackWordlist(wordlist, test, {
          builtins: builtinWords(entries.map((e) => e.user)),
          onProgress,
        });
        for (const e of crackable) {
          if (e.pw !== null) {
            out.push({
              type: 'kv',
              label: T('cracked', { user: e.user || e.scheme!.name }),
              entries: [
                [T('col.user'), e.user || '—'],
                [T('crack.pw'), e.pw],
                [T('crack.scheme'), e.scheme!.name],
              ],
            });
          } else {
            out.push({
              type: 'text',
              label: T('miss', { user: e.user || e.scheme!.name }),
              value: T('miss.body', { n: res.tested }),
            });
          }
        }
        out.push({
          type: 'text',
          label: T('speed'),
          value: T('speed.val', { n: res.tested, ms: res.elapsed }),
        });
      }
    }

    const hashesTxt = `${entries.map((e) => (e.user ? `${e.user}:${e.hash}` : e.hash)).join('\n')}\n`;
    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: mdTable(
            [T('col.user'), T('col.scheme'), T('col.mode'), T('col.john')],
            entries.map((e) => [
              e.user || '—',
              e.scheme ? e.scheme.name : T('unknown'),
              e.scheme?.hc ?? '—',
              e.scheme?.john ?? '—',
            ]),
          ),
        },
        { heading: T('wu.hashes'), body: codeBlock('', hashesTxt.trim()) },
        {
          heading: T('wu.crack'),
          body: `${T('wu.crackBody')}\n\n${codeBlock(
            'sh',
            [
              ...new Set(entries.filter((e) => e.scheme?.hc).map((e) => hashcat(e.scheme!, users))),
            ].join('\n'),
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
        { name: 'shadow-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});
