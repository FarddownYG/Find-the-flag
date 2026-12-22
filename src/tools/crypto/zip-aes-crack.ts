/**
 * WinZip AES ZIP hash extractor and weak-password cracker. ZipCrypto is handled by the
 * `zipcrypto-crack` tool; WinZip AES (compression method 99, the AE-1/AE-2 extra field 0x9901) is
 * what this one takes. It reads each AES entry's salt, 2-byte password-verification value and
 * 10-byte authentication code, builds the hashcat `$zip2$` line (mode 13600) and exports it, and
 * tries a short wordlist in the browser. A candidate is confirmed without AES: the key schedule is
 * PBKDF2-HMAC-SHA1(password, salt, 1000) → encKey || authKey || verify, so the derived verify must
 * match the stored 2 bytes and HMAC-SHA1(authKey, ciphertext) must match the 10-byte code.
 */
import { createHMAC, createSHA1, pbkdf2 } from 'hash-wasm';
import { bool, defineTool, wordlist as wordlistOpt } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { FileInput, Output } from '../../core/types';
import { buildWriteup, codeBlock, mdTable } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { bytesEqualAt, toHex, utf8Encode } from '../../lib/bytes';
import { parseZip } from '../forensics/_zip';
import { COMMON_PASSWORDS } from '../forensics/_passwords';
import { crackWordlist, type WordlistProgress } from '../../core/wordlist';
import { pageCaller, reportProgress } from '../../core/page-bridge';

const T = toolT('zip-aes-crack');

const KDF_ITERATIONS = 1000;
/** WinZip AES strength code → { salt bytes, AES key bytes }. */
const STRENGTH: Record<number, { salt: number; key: number }> = {
  1: { salt: 8, key: 16 },
  2: { salt: 12, key: 24 },
  3: { salt: 16, key: 32 },
};

interface AesEntry {
  name: string;
  strength: number;
  salt: Uint8Array;
  verify: Uint8Array;
  ciphertext: Uint8Array;
  authCode: Uint8Array;
}

/** Split each WinZip AES entry's data into salt, verify, ciphertext and authentication code. */
function readEntries(bytes: Uint8Array): AesEntry[] {
  const info = parseZip(bytes);
  if (!info) return [];
  const out: AesEntry[] = [];
  for (const e of info.entries) {
    if (!e.aes || e.dataStart < 0) continue;
    const s = STRENGTH[e.aes.strength];
    if (!s) continue;
    const data = bytes.subarray(e.dataStart, e.dataStart + e.csize);
    const min = s.salt + 2 + 10;
    if (data.length < min) continue;
    out.push({
      name: e.name,
      strength: e.aes.strength,
      salt: data.subarray(0, s.salt),
      verify: data.subarray(s.salt, s.salt + 2),
      ciphertext: data.subarray(s.salt + 2, data.length - 10),
      authCode: data.subarray(data.length - 10),
    });
  }
  return out;
}

/** Longest ciphertext hashcat's mode 13600 loads. */
const HASHCAT_MAX = 8192;

/**
 * The hashcat / John `$zip2$` line (mode 13600). The ciphertext is part of it: the crackers
 * compute the authentication code over it, so a line without it can never match.
 */
function zip2Hash(e: AesEntry): string {
  return `$zip2$*0*${e.strength}*0*${toHex(e.salt)}*${toHex(e.verify)}*${e.ciphertext.length.toString(
    16,
  )}*${toHex(e.ciphertext)}*${toHex(e.authCode)}*$/zip2$`;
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
  id: 'zip-aes-crack',
  name: 'WinZip AES cracker',
  category: 'crypto',
  description:
    'Pull the hashcat $zip2$ hash (mode 13600) from a WinZip AES-encrypted ZIP (method 99, AE-1/AE-2), export it, and try a short wordlist on weak passwords in the browser — confirmed with PBKDF2-HMAC-SHA1 and the 10-byte authentication code, no AES needed. For ZipCrypto archives use the ZipCrypto tool.',
  tags: [
    'zip',
    'winzip',
    'aes',
    'zip2john',
    'zip2hashcat',
    'ae-1',
    'ae-2',
    'pbkdf2',
    'hashcat',
    'john',
    'archive',
  ],
  input: 'bytes',
  live: false,
  options: {
    crack: bool('Try a short wordlist on the password', true, {
      hint: 'Derives PBKDF2-HMAC-SHA1 for each candidate and checks the authentication code — only weak passwords are found here. Export the $zip2$ hash for a GPU run.',
    }),
    wordlist: wordlistOpt('Wordlist (optional)', {
      hint: 'Streamed from disk, any size (rockyou.txt, .gz ok); the built-in list is tried first.',
    }),
  },
  examples: [
    {
      label: 'A WinZip AES-256 archive: the $zip2$ hash',
      input: { sample: 'winzip-aes.zip' },
      options: { crack: false },
      expect: '$zip2$*0*3*0*',
    },
    {
      label: 'A weak WinZip AES password, cracked here',
      input: { sample: 'winzip-aes.zip' },
      expect: 'infected',
    },
  ],
  async run(input: FileInput, { crack, wordlist }): Promise<Output[]> {
    const entries = readEntries(input.bytes);
    if (entries.length === 0) throw new ToolError(T('error.none'));

    const out: Output[] = [];
    out.push({
      type: 'table',
      label: T('summary', { n: entries.length }),
      columns: [T('col.name'), T('col.strength'), T('col.mode')],
      rows: entries.map((e) => [e.name || '—', `AES-${STRENGTH[e.strength]!.key * 8}`, '13600']),
    });

    const fits = entries.filter((e) => e.ciphertext.length <= HASHCAT_MAX);
    const smallest = entries.reduce((a, b) => (b.ciphertext.length < a.ciphertext.length ? b : a));
    const hashes = (fits.length ? fits : [smallest]).map(zip2Hash);
    if (fits.length < entries.length) {
      out.push({
        type: 'note',
        level: fits.length ? 'info' : 'warn',
        text: fits.length
          ? T('note.tooBig', { count: entries.length - fits.length })
          : T('note.allTooBig'),
      });
    }
    out.push({ type: 'text', label: T('hash'), value: hashes.join('\n') });
    out.push({
      type: 'text',
      label: T('gpu'),
      value: `hashcat -m 13600 zip.txt rockyou.txt\njohn --format=ZIP zip.txt --wordlist=rockyou.txt`,
    });

    if (crack) {
      const sha1 = createSHA1();
      const targets = entries.map((e) => ({ e, pw: null as string | null }));
      const matches = async (e: (typeof entries)[number], pw: Uint8Array): Promise<boolean> => {
        const { key } = STRENGTH[e.strength]!;
        const dk = await pbkdf2({
          password: pw,
          salt: e.salt,
          iterations: KDF_ITERATIONS,
          hashLength: 2 * key + 2,
          hashFunction: sha1,
          outputType: 'binary',
        });
        // 2-byte verifier is a cheap prefilter; the 10-byte MAC is the real check.
        if (dk[2 * key] !== e.verify[0] || dk[2 * key + 1] !== e.verify[1]) return false;
        const hmac = await createHMAC(createSHA1(), dk.subarray(key, 2 * key));
        hmac.init();
        hmac.update(e.ciphertext);
        const mac = hmac.digest('binary').subarray(0, 10);
        return bytesEqualAt(mac, e.authCode, 0);
      };
      const test = async (pw: string, raw?: Uint8Array): Promise<boolean> => {
        const bytes = raw ?? utf8Encode(pw);
        let all = true;
        for (const tgt of targets) {
          if (tgt.pw === null && (await matches(tgt.e, bytes))) tgt.pw = pw;
          if (tgt.pw === null) all = false;
        }
        return all;
      };
      const res = await crackWordlist(wordlist, test, {
        builtins: COMMON_PASSWORDS,
        onProgress,
      });
      for (const tgt of targets) {
        if (tgt.pw !== null) {
          out.push({
            type: 'kv',
            label: T('cracked', { name: tgt.e.name || '—' }),
            entries: [[T('col.pw'), tgt.pw]],
          });
        }
      }
      out.push({
        type: 'text',
        label: T('speed'),
        value: T('speed.val', { n: res.tested, ms: res.elapsed }),
      });
    }

    const hashText = `${hashes.join('\n')}\n`;
    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: mdTable(
            [T('col.name'), T('col.strength'), T('col.mode')],
            entries.map((e) => [e.name || '—', `AES-${STRENGTH[e.strength]!.key * 8}`, '13600']),
          ),
        },
        { heading: T('wu.hashes'), body: codeBlock('', hashText.trim()) },
        {
          heading: T('wu.crack'),
          body: `${T('wu.crackBody')}\n\n${codeBlock('sh', 'hashcat -m 13600 zip.txt rockyou.txt')}`,
        },
      ],
      { title: T('wu.title') },
    );
    out.push({
      type: 'files',
      label: T('files'),
      files: [
        { name: 'zip.txt', data: utf8Encode(hashText), note: T('file.hash') },
        { name: 'zip-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});
