/**
 * Encrypted-PDF hash extractor and weak-password cracker. It reads the /Encrypt dictionary of a
 * password-protected PDF, builds the pdf2john / hashcat `$pdf$` hash, maps the revision to the
 * hashcat mode (10400/10500/10600/10700) and exports the hash file and GPU command. It also opens
 * the file with the empty user password (a common owner-only protection) and tries a short wordlist
 * on the user password in the browser, confirmed by rederiving the file key — the full Standard
 * security handler already in the PDF engine, so a found password is proven, never guessed.
 */
import { bool, defineTool, wordlist as wordlistOpt } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { FileInput, Output } from '../../core/types';
import { buildWriteup, codeBlock } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { toHex, utf8Encode } from '../../lib/bytes';
import type { EncryptInfo } from '../forensics/_pdf-crypt';
import { encryptionLabel, permissionsAllowed, unlock } from '../forensics/_pdf-crypt';
import { PdfDoc } from '../forensics/_pdf-doc';
import { COMMON_PASSWORDS } from '../forensics/_passwords';
import { crackWordlist, type WordlistProgress } from '../../core/wordlist';
import { pageCaller, reportProgress } from '../../core/page-bridge';

const T = toolT('pdf-crack');

/** hashcat mode for the PDF Standard security handler revision. */
function hashcatMode(r: number): number {
  if (r <= 2) return 10400;
  if (r <= 4) return 10500;
  if (r === 5) return 10600;
  return 10700;
}

/** The pdf2john / hashcat `$pdf$` line (openwall field order: id, U, O, OE, UE). */
function pdfHash(enc: EncryptInfo): string {
  const limit = enc.r >= 5 ? 48 : 32;
  const seg = (b: Uint8Array) => `${Math.min(b.length, limit)}*${toHex(b.subarray(0, limit))}`;
  const parts: string[] = [
    `$pdf$${enc.v}`,
    String(enc.r),
    String(enc.bits),
    String(enc.p),
    enc.encryptMetadata ? '1' : '0',
    String(enc.id0.length),
    toHex(enc.id0),
    seg(enc.u),
    seg(enc.o),
  ];
  if (enc.r >= 5) {
    if (enc.oe) parts.push(seg(enc.oe));
    if (enc.ue) parts.push(seg(enc.ue));
  }
  return parts.join('*');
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
  id: 'pdf-crack',
  name: 'PDF password extractor',
  category: 'crypto',
  description:
    'Pull the pdf2john/hashcat $pdf$ hash from a password-protected PDF, map the revision to the hashcat mode (10400/10500/10600/10700) and export the hash file and GPU command. Also opens the file with the empty user password and tries a short wordlist on weak user passwords in the browser, confirmed by rederiving the key.',
  tags: [
    'pdf',
    'pdf2john',
    'pdfcrack',
    'encrypted pdf',
    'owner password',
    'user password',
    'hashcat',
    'john',
    'rc4',
    'aes',
  ],
  input: 'bytes',
  live: false,
  options: {
    crack: bool('Try a short wordlist on the user password', true, {
      hint: 'Rederives the file key for each candidate — only weak user passwords are found here. Export the $pdf$ hash for a GPU run.',
    }),
    wordlist: wordlistOpt('Wordlist (optional)', {
      hint: 'Streamed from disk, any size (rockyou.txt, .gz ok); the built-in list is tried first.',
    }),
  },
  examples: [
    {
      label: 'An RC4-128 PDF opened with the empty user password',
      input: { sample: 'pdf-encrypted-rc4.pdf' },
      expect: '$pdf$2*3*128*',
    },
    {
      label: 'The hashcat mode for a 128-bit PDF',
      input: { sample: 'pdf-encrypted-rc4.pdf' },
      options: { crack: false },
      expect: 'hashcat -m 10500',
    },
  ],
  async run(input: FileInput, { crack, wordlist }): Promise<Output[]> {
    const doc = await PdfDoc.open(input.bytes, { passwords: [] });
    const enc = doc.encrypt;
    if (!enc) throw new ToolError(T('error.none'));

    const out: Output[] = [];
    const mode = hashcatMode(enc.r);
    const perms = permissionsAllowed(enc.p);

    out.push({
      type: 'kv',
      label: T('summary'),
      entries: [
        [T('kv.method'), encryptionLabel(enc)],
        [T('kv.vr'), `V ${enc.v}, R ${enc.r}`],
        [T('kv.mode'), String(mode)],
        [T('kv.perms'), perms.length ? perms.join(', ') : T('perms.none')],
      ],
    });

    if (!enc.supported) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.unsupported', { what: enc.problem ?? '' }),
      });
    }

    const hash = pdfHash(enc);
    out.push({ type: 'text', label: T('hash'), value: hash });
    out.push({
      type: 'text',
      label: T('gpu'),
      value: `hashcat -m ${mode} pdf.txt rockyou.txt\njohn --format=PDF pdf.txt --wordlist=rockyou.txt`,
    });

    // The empty user password is a common owner-only protection.
    if (doc.unlocked?.ok && doc.unlocked.password === 'empty') {
      out.push({ type: 'note', level: 'info', text: T('note.empty') });
    } else if (crack && enc.supported) {
      const test = async (pw: string): Promise<boolean> => {
        const r = await unlock(enc, [pw]);
        return r.ok && r.password === 'given';
      };
      const res = await crackWordlist(wordlist, test, {
        builtins: COMMON_PASSWORDS,
        onProgress,
      });
      if (res.found !== null) {
        out.push({ type: 'kv', label: T('cracked'), entries: [[T('kv.pw'), res.found]] });
      } else {
        out.push({ type: 'note', level: 'info', text: T('miss', { n: res.tested }) });
      }
      out.push({
        type: 'text',
        label: T('speed'),
        value: T('speed.val', { n: res.tested, ms: res.elapsed }),
      });
    }

    const writeup = buildWriteup(
      [
        {
          heading: T('wu.found'),
          body: `${T('kv.method')}: ${encryptionLabel(enc)} · V ${enc.v}, R ${enc.r} · hashcat -m ${mode}`,
        },
        { heading: T('wu.hashes'), body: codeBlock('', hash) },
        {
          heading: T('wu.crack'),
          body: `${T('wu.crackBody')}\n\n${codeBlock('sh', `hashcat -m ${mode} pdf.txt rockyou.txt`)}`,
        },
      ],
      { title: T('wu.title') },
    );
    out.push({
      type: 'files',
      label: T('files'),
      files: [
        { name: 'pdf.txt', data: utf8Encode(`${hash}\n`), note: T('file.hash') },
        { name: 'pdf-writeup.md', data: utf8Encode(writeup), note: T('file.writeup') },
      ],
    });
    return out;
  },
});
