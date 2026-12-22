/**
 * Generic raw-hash cracker. Paste one or more unsalted hashes (MD5, SHA-1, SHA-256, SHA-512 or
 * NTLM / NT = MD4 of the UTF-16LE password), supply a wordlist, and it recovers the password in
 * the browser by streaming the list and recomputing the hash of each candidate — so a hit is a
 * real match, never a guess. It also exports the exact hashcat (-m 0/100/1400/1700/1000) and John
 * commands plus a hash file for a full GPU run on a big list.
 *
 * The wordlist is read as a STREAM (core/wordlist.ts): a 20 GB rockyou.txt is fine, nothing is
 * loaded into memory, progress and Stop are live.
 */
import {
  createMD4,
  createMD5,
  createSHA1,
  createSHA256,
  createSHA512,
  type IHasher,
} from 'hash-wasm';
import { bool, defineTool, select, wordlist } from '../../core/define';
import { ToolError } from '../../core/errors';
import { pageCaller, reportProgress } from '../../core/page-bridge';
import type { Output, WordlistFile } from '../../core/types';
import { crackWordlist, type WordlistProgress } from '../../core/wordlist';
import { buildWriteup, codeBlock, mdTable } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { utf8Encode } from '../../lib/bytes';
import { COMMON_PASSWORDS } from '../forensics/_passwords';

const T = toolT('hash-crack');

type Algo = 'md5' | 'sha1' | 'sha256' | 'sha512' | 'ntlm';

interface AlgoInfo {
  /** Hex length that identifies the hash when the algorithm is on auto. */
  hex: number;
  hashcat: string;
  john: string;
  /** Pretty name. */
  name: string;
}

const ALGOS: Record<Algo, AlgoInfo> = {
  md5: { hex: 32, hashcat: '0', john: 'raw-md5', name: 'MD5' },
  ntlm: { hex: 32, hashcat: '1000', john: 'nt', name: 'NTLM (NT)' },
  sha1: { hex: 40, hashcat: '100', john: 'raw-sha1', name: 'SHA-1' },
  sha256: { hex: 64, hashcat: '1400', john: 'raw-sha256', name: 'SHA-256' },
  sha512: { hex: 128, hashcat: '1700', john: 'raw-sha512', name: 'SHA-512' },
};

const isHex = (s: string, n?: number) =>
  /^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0 && (n === undefined || s.length === n);

/** Pull the hashes out of the pasted text: one per line, or `user:hash`; bare hex only. */
function parse(text: string): { user: string; hash: string }[] {
  const out: { user: string; hash: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (isHex(line)) {
      out.push({ user: '', hash: line.toLowerCase() });
      continue;
    }
    const colon = line.lastIndexOf(':');
    if (colon > 0) {
      const tail = line.slice(colon + 1).trim();
      if (isHex(tail)) out.push({ user: line.slice(0, colon), hash: tail.toLowerCase() });
    }
  }
  return out;
}

/** The algorithms whose hex length matches, in a sensible order (MD5 before NTLM at 32). */
function algosFor(hash: string, chosen: Algo | 'auto'): Algo[] {
  if (chosen !== 'auto') return [chosen];
  const order: Algo[] = ['md5', 'ntlm', 'sha1', 'sha256', 'sha512'];
  return order.filter((a) => ALGOS[a].hex === hash.length);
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

/** A reusable hasher for one algorithm (created once, then synchronous per candidate). */
async function hasherFor(algo: Algo): Promise<(pw: string, raw?: Uint8Array) => string> {
  const make: Record<Algo, () => Promise<IHasher>> = {
    md5: createMD5,
    sha1: createSHA1,
    sha256: createSHA256,
    sha512: createSHA512,
    ntlm: createMD4,
  };
  const h = await make[algo]();
  return (pw, raw) => {
    h.init();
    h.update(algo === 'ntlm' ? utf16le(pw) : (raw ?? utf8Encode(pw)));
    return h.digest('hex');
  };
}

export default defineTool({
  id: 'hash-crack',
  name: 'Hash cracker (wordlist)',
  category: 'crypto',
  description:
    'Recover the password behind a raw MD5, SHA-1, SHA-256, SHA-512 or NTLM hash with a wordlist, right in the browser (a 20 GB rockyou.txt is read as a stream), and export the hashcat / John command for a GPU run.',
  tags: [
    'crack',
    'cracker',
    'crack md5',
    'crack hash',
    'md5 crack',
    'md5',
    'sha1',
    'sha256',
    'sha512',
    'ntlm',
    'nt',
    'wordlist',
    'rockyou',
    'dictionary',
    'bruteforce',
    'hashcat',
    'john',
    'password',
    'reverse md5',
    'raw-md5',
  ],
  input: 'text',
  placeholder: '5f4dcc3b5aa765d61d8327deb882cf99\nadmin:21232f297a57a5a743894a0e4a801fc3',
  live: false,
  options: {
    algo: select(
      'Hash type',
      [
        { value: 'auto', label: 'Auto (by length)' },
        { value: 'md5', label: 'MD5 (hashcat 0)' },
        { value: 'sha1', label: 'SHA-1 (100)' },
        { value: 'sha256', label: 'SHA-256 (1400)' },
        { value: 'sha512', label: 'SHA-512 (1700)' },
        { value: 'ntlm', label: 'NTLM / NT (1000)' },
      ],
      'auto',
    ),
    crack: bool('Try the wordlist in the browser', true, {
      hint: 'Recomputes the hash of each word and stops on a real match. Off = export only.',
    }),
    wordlist: wordlist('Wordlist (rockyou.txt, .gz ok)', {
      hint: 'Streamed from disk — any size. A short built-in list is tried first when none is given.',
    }),
  },
  examples: [
    {
      label: 'MD5 of "password" cracked by the built-in list',
      input: '5f4dcc3b5aa765d61d8327deb882cf99',
      expect: 'password',
    },
    {
      label: 'A SHA-1 hash exports the hashcat command',
      input: '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8',
      options: { crack: false },
      expect: 'hashcat -m 100',
    },
  ],
  async run(text, { algo, crack, wordlist: list }): Promise<Output[]> {
    const entries = parse(text);
    if (entries.length === 0) throw new ToolError(T('error.none'));

    const chosen = algo as Algo | 'auto';
    const out: Output[] = [];

    // What algorithm(s) each hash could be, for the summary and the export.
    const rows = entries.map((e) => {
      const cands = algosFor(e.hash, chosen);
      return { ...e, algos: cands };
    });
    const unknown = rows.filter((r) => r.algos.length === 0);
    const known = rows.filter((r) => r.algos.length > 0);
    if (known.length === 0) throw new ToolError(T('error.length'));

    out.push({
      type: 'table',
      label: T('summary', { n: known.length }),
      columns: [T('col.user'), T('col.hash'), T('col.type')],
      rows: known.map((r) => [
        r.user || '—',
        r.hash.length > 24 ? `${r.hash.slice(0, 16)}…` : r.hash,
        r.algos.map((a) => ALGOS[a].name).join(' / '),
      ]),
    });
    if (unknown.length) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.unknown', { list: unknown.map((u) => u.hash.slice(0, 12)).join(', ') }),
      });
    }

    // Export: one hashcat + John line per distinct algorithm present.
    const present = [...new Set(known.flatMap((r) => r.algos))];
    const cmd = present
      .map(
        (a) =>
          `hashcat -m ${ALGOS[a].hashcat} hashes.txt rockyou.txt\njohn --format=${ALGOS[a].john} hashes.txt --wordlist=rockyou.txt`,
      )
      .join('\n');
    out.push({ type: 'text', label: T('gpu'), value: cmd });

    if (crack) {
      // Build one hasher per algorithm actually needed, reused across all candidates.
      const needed = [...new Set(known.flatMap((r) => r.algos))];
      const hashers = new Map<Algo, (pw: string, raw?: Uint8Array) => string>();
      for (const a of needed) hashers.set(a, await hasherFor(a));

      // Targets still to find, grouped so one pass over the wordlist cracks them all.
      const targets = known.map((r) => ({ ...r, found: null as string | null }));
      const onProgress = pageCaller()
        ? (p: WordlistProgress) =>
            reportProgress({
              bytesRead: p.bytesRead,
              bytesTotal: p.bytesTotal,
              tested: p.tested,
              elapsed: p.elapsed,
            })
        : undefined;

      const test = (pw: string, raw?: Uint8Array): boolean => {
        let all = true;
        for (const tgt of targets) {
          if (tgt.found !== null) continue;
          for (const a of tgt.algos) {
            if (hashers.get(a)!(pw, raw) === tgt.hash) {
              tgt.found = pw;
              break;
            }
          }
          if (tgt.found === null) all = false;
        }
        return all; // stop only once every hash is cracked
      };

      const res = await crackWordlist(list as WordlistFile | null, test, {
        // The built-in list gets cheap variants; the user's wordlist is tried verbatim (mangling a
        // 20 GB list would multiply the work for no reason — rules belong on the GPU run).
        builtins: expandBuiltins(),
        onProgress,
      });

      const cracked = targets.filter((t) => t.found !== null);
      for (const tgt of cracked) {
        out.push({
          type: 'kv',
          label: T('cracked', { hash: tgt.hash.slice(0, 12) }),
          entries: [
            [T('col.user'), tgt.user || '—'],
            [T('col.hash'), tgt.hash],
            [T('crack.pw'), tgt.found!],
          ],
        });
      }
      out.push({
        type: 'note',
        level: cracked.length ? 'success' : 'info',
        text: cracked.length
          ? T('note.done', { n: cracked.length, total: targets.length })
          : T('note.miss', { n: res.tested.toLocaleString() }),
      });
      out.push({
        type: 'text',
        label: T('speed'),
        value: T('speed.val', { n: res.tested.toLocaleString(), ms: res.elapsed }),
      });
    }

    const hashFile = `${known.map((r) => r.hash).join('\n')}\n`;
    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: mdTable(
            [T('col.hash'), T('col.type')],
            known.map((r) => [r.hash, r.algos.map((a) => ALGOS[a].name).join(' / ')]),
          ),
        },
        { heading: T('wu.cmd'), body: codeBlock('sh', cmd) },
      ],
      { title: T('wu.title') },
    );
    out.push({
      type: 'files',
      label: T('files'),
      files: [
        { name: 'hashes.txt', data: utf8Encode(hashFile), note: T('file.hashes') },
        { name: 'hash-crack-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});

/** The built-in common passwords plus a few cheap variants of each (the streamed list is verbatim). */
function* expandBuiltins(): Generator<string> {
  for (const word of COMMON_PASSWORDS) {
    yield word;
    if (word.length > 32) continue;
    yield `${word}1`;
    yield `${word}!`;
    yield `${word}123`;
    if (word[0] && word[0] >= 'a' && word[0] <= 'z') yield word[0].toUpperCase() + word.slice(1);
  }
}
