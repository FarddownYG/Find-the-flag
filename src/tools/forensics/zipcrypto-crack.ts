/**
 * ZipCrypto cracker — the Biham-Kocher known-plaintext attack on traditional PKWARE encryption.
 *
 * For archives the user is entitled to open (CTF, forensics on their own files). ZipCrypto is a weak
 * stream cipher whose whole archive shares one internal key state. With at least 12 contiguous bytes
 * of known plaintext of one entry's *compressed* stream, that state is recovered (heavy search in
 * WebAssembly, off the UI thread, cancellable) and every entry is decrypted — the password is never
 * needed. WinZip AES (method 99 / extra 0x9901) is a different, strong scheme: it is detected and
 * refused, never attacked.
 */
import { inflateSync, zipSync } from 'fflate';
import { bool, defineTool, file, number, text } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { FileInput, Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { isValidUtf8, printableRatio, utf8Decode } from '../../lib/bytes';
import { crc32, deflateScan } from '../../lib/signatures';
import {
  decryptFromState,
  type KeyState,
  keysFromPassword,
  recoverBaseKeys,
  ZIPCRYPTO_HEADER,
} from './_zipcrypto-attack';
import { getRecoverKeys } from './_zipcrypto-wasm';
import { COMMON_PASSWORDS } from './_passwords';
import { METHOD_NAMES, parseZip, type ZipEntry, type ZipInfo } from './_zip';

const T = toolT('zipcrypto-crack');

/** A warning is shown below this many known bytes: the search is slower and may be ambiguous. */
const COMFORTABLE = 40;
const MAX_OUTPUT = 256 * 1024 * 1024;

const hex8 = (n: number) => (n >>> 0).toString(16).padStart(8, '0');

interface Exploitable {
  entry: ZipEntry;
  /** The stored bytes: 12-byte header followed by the encrypted compressed data. */
  cipher: Uint8Array;
}

/** ZipCrypto entries we can actually attack: encrypted, not AES, with a long enough body. */
function exploitable(info: ZipInfo, b: Uint8Array): Exploitable[] {
  const out: Exploitable[] = [];
  for (const e of info.entries) {
    if (!e.encrypted || e.aes || e.dataStart < 0) continue;
    if (e.method !== 0 && e.method !== 8) continue;
    const cipher = b.subarray(e.dataStart, Math.min(b.length, e.dataStart + e.csize));
    if (cipher.length < ZIPCRYPTO_HEADER + 12) continue;
    out.push({ entry: e, cipher });
  }
  return out;
}

/** The raw compressed stream of a plaintext-archive entry (its deflate bytes, or stored bytes). */
function compressedStream(b: Uint8Array, e: ZipEntry): Uint8Array | null {
  if (e.dataStart < 0 || e.encrypted) return null;
  return b.subarray(e.dataStart, Math.min(b.length, e.dataStart + e.csize));
}

/** The decompressed bytes of a plaintext-archive entry (for matching the target CRC, and STORED). */
function decompress(b: Uint8Array, e: ZipEntry): Uint8Array | null {
  const raw = compressedStream(b, e);
  if (!raw) return null;
  if (e.method === 0) return raw;
  if (e.method !== 8) return null;
  const scan = deflateScan(raw, 0);
  if (!scan || scan.size > MAX_OUTPUT) return null;
  try {
    return inflateSync(raw.subarray(0, scan.end));
  } catch {
    return null;
  }
}

interface Known {
  /** The entry we attack. */
  target: Exploitable;
  /** The known plaintext of its compressed stream, starting `offset` bytes in. */
  plaintext: Uint8Array;
  offset: number;
  /** How the plaintext was obtained, for the trace. */
  source: string;
}

/**
 * A guessed plaintext typed in the box: UTF-8, with \n \r \t \\ and \xNN escapes so a file's
 * exact bytes (trailing newline included) can be written on one line.
 */
export function typedPlaintext(s: string): Uint8Array {
  const out: number[] = [];
  const enc = new TextEncoder();
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length) {
      const n = s[i + 1]!;
      const simple: Record<string, number> = { n: 10, r: 13, t: 9, '\\': 92, '0': 0 };
      if (n in simple) {
        out.push(simple[n]!);
        i++;
        continue;
      }
      const hex = /^x([0-9a-fA-F]{2})/.exec(s.slice(i + 1));
      if (hex) {
        out.push(parseInt(hex[1]!, 16));
        i += 3;
        continue;
      }
    }
    const cp = s.codePointAt(i)!;
    if (cp > 0xffff) i++;
    out.push(...enc.encode(String.fromCodePoint(cp)));
  }
  return Uint8Array.from(out);
}

/**
 * Work out the known plaintext of the compressed stream of one exploitable entry, from either a
 * plaintext archive (needed for DEFLATE) or a known file (STORED, confirmed by CRC first). Throws a
 * user error that explains exactly what is missing or wrong.
 */
function findKnown(
  targets: Exploitable[],
  knownFile: FileInput | null,
  archive: FileInput | null,
  offset: number,
): Known {
  const byCrc = (crc: number) => targets.find((t) => t.entry.crc === crc);

  if (archive) {
    const info = parseZip(archive.bytes);
    if (!info) throw new ToolError(T('error.archiveNotZip'));
    for (const pe of info.entries) {
      if (pe.kind !== 'file' || pe.encrypted) continue;
      const plain = decompress(archive.bytes, pe);
      if (!plain) continue;
      const target = byCrc(crc32(plain));
      if (!target) continue;
      // DEFLATE target: the known plaintext is the *compressed* stream, which must come from an
      // entry compressed the same way. STORED target: the decompressed bytes are the plaintext.
      if (target.entry.method === 8) {
        const stream = pe.method === 8 ? compressedStream(archive.bytes, pe) : null;
        if (!stream) {
          throw new ToolError(T('error.archiveNotDeflate', { name: target.entry.name }));
        }
        return {
          target,
          plaintext: stream,
          offset: 0,
          source: T('source.archive', { name: pe.name }),
        };
      }
      return {
        target,
        plaintext: plain,
        offset: 0,
        source: T('source.archive', { name: pe.name }),
      };
    }
    throw new ToolError(T('error.archiveNoMatch'));
  }

  if (knownFile) {
    const crc = crc32(knownFile.bytes);
    const target = byCrc(crc);
    if (!target) throw new ToolError(T('error.crcNoMatch', { crc: hex8(crc) }));
    if (target.entry.method === 8) {
      throw new ToolError(T('error.needArchive', { name: target.entry.name }));
    }
    return {
      target,
      plaintext: knownFile.bytes,
      offset,
      source: T('source.known', { name: knownFile.name ?? 'file', crc: hex8(crc) }),
    };
  }

  throw new ToolError(T('error.noPlaintext'));
}

interface Decrypted {
  name: string;
  data: Uint8Array;
  crcOk: boolean;
  problem: string | null;
}

/** Decrypt one entry from the recovered base keys (and inflate it if it is DEFLATE). */
function decryptEntry(base: KeyState, b: Uint8Array, e: ZipEntry): Decrypted {
  const cipher = b.subarray(e.dataStart, Math.min(b.length, e.dataStart + e.csize));
  const { data: body } = decryptFromState(base, cipher);
  let data = body;
  if (e.method === 8) {
    const scan = deflateScan(body, 0);
    if (!scan || scan.size > MAX_OUTPUT) {
      return { name: e.name, data: new Uint8Array(0), crcOk: false, problem: T('entry.inflate') };
    }
    try {
      data = inflateSync(body.subarray(0, scan.end));
    } catch {
      return { name: e.name, data: new Uint8Array(0), crcOk: false, problem: T('entry.inflate') };
    }
  } else if (e.method !== 0) {
    return {
      name: e.name,
      data: new Uint8Array(0),
      crcOk: false,
      problem: T('entry.method', { method: METHOD_NAMES[e.method] ?? `#${e.method}` }),
    };
  }
  const crcOk = crc32(data) === e.crc;
  return { name: e.name, data, crcOk, problem: null };
}

/** The 12-byte header's last byte is a check value; it rules out wrong keys before the CRC. */
function headerLooksRight(base: KeyState, cipher: Uint8Array, e: ZipEntry): boolean {
  const { header } = decryptFromState(base, cipher.subarray(0, ZIPCRYPTO_HEADER));
  const last = header[ZIPCRYPTO_HEADER - 1];
  const fromCrc = (e.crc >>> 24) & 0xff;
  const fromTime = (e.dosTime >>> 8) & 0xff;
  return e.hasDescriptor ? last === fromCrc || last === fromTime : last === fromCrc;
}

function isTextual(b: Uint8Array): boolean {
  return b.length > 0 && b.length <= 200_000 && isValidUtf8(b) && printableRatio(b) > 0.9;
}

/** A line like "password: hunter2" in a decrypted text file — chained archives hide these. */
function passwordHint(text: string): string | null {
  const m = text.match(/\b(pass(?:word|phrase)?|pwd|mot de passe|code|key)\s*[:=]\s*(\S.{0,60})/i);
  return m ? m[0].trim() : null;
}

/** Previews, password hints and the downloadable files (plus a re-emitted password-free ZIP). */
function emitDecryptedFiles(
  out: Output[],
  ok: Decrypted[],
  decrypted: Decrypted[],
  name: string | undefined,
  reEmit: boolean,
): void {
  const previews: string[] = [];
  for (const d of ok) {
    if (isTextual(d.data)) {
      const text = utf8Decode(d.data.subarray(0, 4000));
      const hint = passwordHint(text);
      if (hint)
        out.push({ type: 'note', level: 'info', text: T('note.password', { name: d.name, hint }) });
      previews.push(ok.length > 1 ? `=== ${d.name} ===\n${text}` : text);
    }
  }
  if (previews.length > 0)
    out.push({ type: 'text', label: T('label.preview'), value: previews.join('\n\n') });

  const files = ok.map((d) => ({
    name: d.name,
    data: d.data.byteLength === d.data.buffer.byteLength ? d.data : d.data.slice(),
    note: d.crcOk ? T('file.crcOk') : T('file.crcBad'),
  }));
  if (reEmit && ok.length > 0) {
    const map: Record<string, Uint8Array> = {};
    for (const d of ok) map[d.name] = d.data;
    const base2 = (name ? name.split(/[\\/]/).pop()! : 'archive').replace(/\.zip$/i, '');
    try {
      files.unshift({ name: `${base2}-decrypted.zip`, data: zipSync(map), note: T('file.rezip') });
    } catch {
      /* a name fflate rejects: skip the re-emitted zip, keep the individual files */
    }
  }
  if (files.length > 0) out.push({ type: 'files', label: T('label.files'), files });

  for (const d of decrypted.filter((d) => d.problem))
    out.push({
      type: 'note',
      level: 'warn',
      text: T('note.entryFailed', { name: d.name, problem: d.problem! }),
    });
}

function entryStatus(e: ZipEntry): string {
  if (e.aes) return T('status.aes');
  if (!e.encrypted) return T('status.plain');
  if (e.dataStart < 0) return T('status.noData');
  if (e.method !== 0 && e.method !== 8) return T('status.method');
  if (e.csize < ZIPCRYPTO_HEADER + 12) return T('status.tooShort');
  return T('status.exploitable');
}

/** At most this many password candidates are tried in the browser (a bounded, cancellable loop). */
const MAX_PW_CANDIDATES = 500_000;

/**
 * The password candidates: the user's wordlist first (one per line), then the built-in common list.
 * De-duplicated, order preserved, capped. Empty lines are dropped.
 */
function pwCandidates(wordlist: Uint8Array | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (w: string) => {
    if (w && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  };
  if (wordlist) for (const line of utf8Decode(wordlist).split(/\r?\n/)) add(line);
  for (const w of COMMON_PASSWORDS) add(w);
  return out.slice(0, MAX_PW_CANDIDATES);
}

/**
 * Try each candidate password against one exploitable entry. The 12-byte header's check byte rules
 * out ~255 of 256 wrong passwords instantly; a survivor is confirmed by fully decrypting, inflating
 * and matching the entry's CRC-32 — so a reported password is never a false positive (like fcrackzip
 * -u, which re-tests with unzip). Returns the password and how many candidates were tried.
 */
function crackPassword(
  target: Exploitable,
  bytes: Uint8Array,
  cands: string[],
): { password: string | null; tried: number } {
  const enc = new TextEncoder();
  let tried = 0;
  for (const pw of cands) {
    tried++;
    const base = keysFromPassword(enc.encode(pw));
    if (!headerLooksRight(base, target.cipher, target.entry)) continue;
    if (decryptEntry(base, bytes, target.entry).crcOk) return { password: pw, tried };
  }
  return { password: null, tried };
}

const lowerHex = (b: Uint8Array): string => {
  let s = '';
  for (const v of b) s += v.toString(16).padStart(2, '0');
  return s;
};

/**
 * The john/hashcat `$pkzip2$` hash of one ZipCrypto entry (full-data form, DT=2), for a GPU run:
 * `zip2john`-compatible, mode 17200 (DEFLATE) / 17210 (STORED). Field order confirmed against a real
 * zip2john sample. CS is the two check bytes (CRC high bytes, or the DOS time when a data descriptor
 * hides the sizes); TC is the DOS time. The data blob is the 12-byte IV followed by the encrypted
 * stream — exactly the stored entry bytes.
 */
function pkzip2Hash(e: ZipEntry, cipher: Uint8Array): string {
  const hx = (n: number) => (n >>> 0).toString(16);
  const cs = e.hasDescriptor
    ? `${((e.dosTime >> 8) & 0xff).toString(16).padStart(2, '0')}${(e.dosTime & 0xff)
        .toString(16)
        .padStart(2, '0')}`
    : `${((e.crc >>> 24) & 0xff).toString(16).padStart(2, '0')}${((e.crc >>> 16) & 0xff)
        .toString(16)
        .padStart(2, '0')}`;
  const tc = `${((e.dosTime >> 8) & 0xff).toString(16).padStart(2, '0')}${(e.dosTime & 0xff)
    .toString(16)
    .padStart(2, '0')}`;
  const offex = e.lhOffset >= 0 && e.dataStart > e.lhOffset ? e.dataStart - e.lhOffset : 0;
  const len = cipher.length; // compressed length including the 12-byte IV
  // $pkzip2$ C * B * DT * MT * CL * UL * CR * OF * OX * CT * DL * CS * TC * DA * $/pkzip2$
  return (
    `$pkzip2$1*1*2*0*${hx(len)}*${hx(e.usize)}*${hx(e.crc)}*0*${hx(offex)}*` +
    `${hx(e.method)}*${hx(len)}*${cs}*${tc}*${lowerHex(cipher)}*$/pkzip2$`
  );
}

export default defineTool({
  id: 'zipcrypto-crack',
  name: 'ZipCrypto cracker (password or known plaintext)',
  category: 'forensics',
  description:
    'Open a ZipCrypto archive two ways: a password attack (try a wordlist in the browser, each guess confirmed by CRC — no false positives) when you know nothing, or the Biham-Kocher known-plaintext attack when you know part of the content. Exports the zip2john / hashcat $pkzip2$ hash for a GPU run. For your own files; WinZip AES is detected and refused.',
  tags: [
    'bkcrack',
    'zipcrypto',
    'known plaintext',
    'pkzip',
    'pkzip2',
    'zip2john',
    'fcrackzip',
    'wordlist',
    'dictionary attack',
    'password attack',
    'biham',
    'kocher',
    'zip password',
    'plaintext attack',
    'hashcat 17200',
    'clair connu',
    'texte clair',
    'crc32',
    'crc',
  ],
  input: 'bytes',
  placeholder: 'Drop the encrypted ZIP (traditional ZipCrypto)',
  options: {
    crack: bool('Try a wordlist on the password', true, {
      hint: 'When you have no known plaintext: try the built-in common passwords (and your wordlist, if any) in the browser. Each guess is confirmed by decrypting an entry and matching its CRC-32, so a hit is never a false positive.',
    }),
    wordlist: file('Wordlist (optional)', 'bytes', {
      hint: 'A password-per-line list (e.g. a slice of rockyou.txt). Tried before the built-in list. The whole run is capped and stays in your browser.',
    }),
    known: file('Known plaintext file', 'bytes', {
      hint: 'A file you believe is inside (for STORED entries). Its CRC-32 is checked against the archive first — a match confirms the plaintext before any cracking.',
    }),
    knownText: text('…or type the known plaintext', '', {
      hint: 'The exact content of a file you believe is inside, e.g. a standard config file. Escapes: \\n (newline), \\t, \\r, \\xNN. Its CRC-32 is compared with every entry first, so you know at once if the guess is exact.',
    }),
    plaintextArchive: file('Plaintext archive (for DEFLATE)', 'bytes', {
      hint: 'For DEFLATE entries the known plaintext is the compressed stream. Zip the known file locally with the same tool/level (e.g. `zip -6 known.zip known.txt`) and drop that archive here.',
    }),
    offset: number('Known-plaintext offset', 0, {
      min: 0,
      hint: 'Bytes into the compressed stream where the known plaintext begins (0 = the start).',
    }),
    reEmit: bool('Offer a decrypted ZIP', true, {
      hint: 'Repackage every decrypted entry into a new, password-free ZIP for download.',
    }),
  },
  // The examples stay to the fast paths (AES detection and the how-to guidance); the actual
  // key recovery is a heavy search proven in zipcrypto-crack.test.ts, not run on every example pass.
  examples: [
    {
      label: 'WinZip AES: detected and refused',
      input: { sample: 'zipcrack-aes.zip' },
      expect: 'AES',
    },
    {
      label: 'Encrypted ZIP: how to supply the known plaintext',
      input: { sample: 'zipcrack-stored.zip' },
      expect: 'CRC first',
    },
    {
      label: 'Weak password: the wordlist attack finds it (no known plaintext)',
      input: { sample: 'zipcrack-password.zip' },
      expect: 'FTF{zipcrypto_password_attack}',
    },
  ],
  async run(
    { bytes, name },
    { crack, wordlist, known: knownFile, knownText, plaintextArchive, offset, reEmit },
  ) {
    const known: FileInput | null =
      knownFile ??
      (knownText ? { bytes: typedPlaintext(knownText), name: T('value.typed') } : null);
    if (bytes.length === 0) throw new ToolError(T('error.empty'));
    const info = parseZip(bytes);
    if (!info) throw new ToolError(T('error.notZip'));

    const out: Output[] = [];
    const rows = info.entries.map((e) => [
      e.name,
      e.usize,
      e.csize,
      e.method === 99 ? 'AES' : (METHOD_NAMES[e.method] ?? `#${e.method}`),
      e.aes ? 'AES' : e.encrypted ? 'ZipCrypto' : T('value.no'),
      hex8(e.crc),
      entryStatus(e),
    ]);
    out.push({
      type: 'table',
      label: T('label.entries'),
      columns: [
        T('col.name'),
        T('col.size'),
        T('col.packed'),
        T('col.method'),
        T('col.encryption'),
        T('col.crc'),
        T('col.status'),
      ],
      rows,
      // Emphasise the entries the attacks can actually open (ZipCrypto, long enough).
      highlight: info.entries.flatMap((e, i) =>
        e.encrypted &&
        !e.aes &&
        e.dataStart >= 0 &&
        (e.method === 0 || e.method === 8) &&
        e.csize >= ZIPCRYPTO_HEADER + 12
          ? [i]
          : [],
      ),
    });

    const aesCount = info.entries.filter((e) => e.aes).length;
    if (aesCount > 0)
      out.push({ type: 'note', level: 'warn', text: T('note.aes', { count: aesCount }) });

    const targets = exploitable(info, bytes);
    if (targets.length === 0) {
      out.push({
        type: 'note',
        // An answer about the archive, not a failure of the run.
        level: aesCount > 0 ? 'warn' : 'info',
        text: aesCount > 0 ? T('note.onlyAes') : T('note.nothing'),
      });
      return out;
    }

    // With no known plaintext: a password (wordlist) attack is the way in. Run it, then explain both
    // attacks. The zip2john / hashcat hash is always offered, for a GPU run on a bigger wordlist.
    if (!known && !plaintextArchive) {
      const exportHash = pkzip2Hash(targets[0]!.entry, targets[0]!.cipher);

      if (crack) {
        const cands = pwCandidates(wordlist ? wordlist.bytes : null);
        const { password, tried } = crackPassword(targets[0]!, bytes, cands);
        if (password !== null) {
          const base = keysFromPassword(new TextEncoder().encode(password));
          const decrypted: Decrypted[] = [];
          for (const e of info.entries) {
            if (!e.encrypted || e.aes || e.dataStart < 0) continue;
            decrypted.push(decryptEntry(base, bytes, e));
          }
          const ok = decrypted.filter((d) => !d.problem);
          const good = ok.filter((d) => d.crcOk).length;
          out.push({
            type: 'note',
            level: 'success',
            text: T('pw.found', { password, tried }),
          });
          out.push({
            type: 'kv',
            label: T('label.keys'),
            entries: [
              [T('pw.password'), password],
              [T('kv.method'), T('pw.method')],
              [T('kv.key0'), hex8(base.k0)],
              [T('kv.key1'), hex8(base.k1)],
              [T('kv.key2'), hex8(base.k2)],
              [T('pw.decrypted'), T('pw.decryptedValue', { good, total: decrypted.length })],
            ],
          });
          emitDecryptedFiles(out, ok, decrypted, name, reEmit);
          return out;
        }
        out.push({ type: 'note', level: 'warn', text: T('pw.none', { tried }) });
      }

      // The GPU path, and how to supply known plaintext instead.
      out.push({ type: 'note', level: 'info', text: T('help.intro', { count: targets.length }) });
      out.push({
        type: 'text',
        label: T('pw.hashLabel'),
        value: exportHash,
      });
      out.push({ type: 'note', level: 'info', text: T('pw.hashHelp') });
      out.push({
        type: 'text',
        label: T('pw.commandsLabel'),
        value: T('pw.commands', { name: name ?? 'archive.zip' }),
      });
      out.push({ type: 'note', level: 'info', text: T('help.crc') });
      out.push({ type: 'note', level: 'info', text: T('help.stored') });
      out.push({ type: 'note', level: 'info', text: T('help.deflate') });
      return out;
    }

    // The known plaintext must be at least 12 contiguous bytes (checked before the CRC match, so an
    // obviously-too-short file gets the clear "need 12 bytes" answer rather than a CRC mismatch).
    if (known && known.bytes.length < 12)
      throw new ToolError(T('error.tooFew', { count: known.bytes.length }));

    const found = findKnown(targets, known, plaintextArchive, Math.max(0, Math.floor(offset)));
    const usable = found.plaintext.subarray(
      found.offset,
      found.target.cipher.length - ZIPCRYPTO_HEADER,
    );
    if (usable.length < 12) throw new ToolError(T('error.tooFew', { count: usable.length }));
    if (usable.length < COMFORTABLE) {
      out.push({ type: 'note', level: 'warn', text: T('note.short', { count: usable.length }) });
    }

    const recover = await getRecoverKeys();
    const result = recoverBaseKeys(recover, found.target.cipher, usable, found.offset);
    if (!result || !headerLooksRight(result.base, found.target.cipher, found.target.entry)) {
      throw new ToolError(T('error.noKeys'));
    }
    const { base } = result;

    // Decrypt every ZipCrypto entry from the shared base keys.
    const decrypted: Decrypted[] = [];
    for (const e of info.entries) {
      if (!e.encrypted || e.aes || e.dataStart < 0) continue;
      decrypted.push(decryptEntry(base, bytes, e));
    }
    const ok = decrypted.filter((d) => !d.problem);
    const good = ok.filter((d) => d.crcOk).length;

    out.push({
      type: 'note',
      level: 'success',
      text: T('note.cracked', { good, total: decrypted.length }),
    });
    out.push({
      type: 'kv',
      label: T('label.keys'),
      entries: [
        [T('kv.method'), found.source],
        [T('kv.offset'), String(found.offset)],
        [T('kv.length'), String(usable.length)],
        [T('kv.key0'), hex8(base.k0)],
        [T('kv.key1'), hex8(base.k1)],
        [T('kv.key2'), hex8(base.k2)],
      ],
    });

    // Trace: the steps anyone can redo by hand.
    out.push({
      type: 'text',
      label: T('label.trace'),
      value: T('trace.body', {
        name: found.target.entry.name,
        offset: found.offset,
        length: usable.length,
        k0: hex8(base.k0),
        k1: hex8(base.k1),
        k2: hex8(base.k2),
      }),
    });

    // Previews + password hints.
    const previews: string[] = [];
    for (const d of ok) {
      if (isTextual(d.data)) {
        const text = utf8Decode(d.data.subarray(0, 4000));
        const hint = passwordHint(text);
        if (hint)
          out.push({
            type: 'note',
            level: 'info',
            text: T('note.password', { name: d.name, hint }),
          });
        previews.push(ok.length > 1 ? `=== ${d.name} ===\n${text}` : text);
      }
    }
    if (previews.length > 0) {
      out.push({ type: 'text', label: T('label.preview'), value: previews.join('\n\n') });
    }

    // Downloadable decrypted files, and a re-emitted password-free ZIP.
    const files = ok.map((d) => ({
      name: d.name,
      data: d.data.byteLength === d.data.buffer.byteLength ? d.data : d.data.slice(),
      note: d.crcOk ? T('file.crcOk') : T('file.crcBad'),
    }));
    if (reEmit && ok.length > 0) {
      const map: Record<string, Uint8Array> = {};
      for (const d of ok) map[d.name] = d.data;
      const base2 = (name ? name.split(/[\\/]/).pop()! : 'archive').replace(/\.zip$/i, '');
      try {
        files.unshift({
          name: `${base2}-decrypted.zip`,
          data: zipSync(map),
          note: T('file.rezip'),
        });
      } catch {
        /* a name fflate rejects: skip the re-emitted zip, keep the individual files */
      }
    }
    if (files.length > 0) out.push({ type: 'files', label: T('label.files'), files });

    const failed = decrypted.filter((d) => d.problem);
    for (const d of failed) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.entryFailed', { name: d.name, problem: d.problem! }),
      });
    }
    return out;
  },
  detect({ bytes }) {
    const info = parseZip(bytes);
    if (!info) return null;
    const hasZipCrypto = info.entries.some((e) => e.encrypted && !e.aes);
    if (hasZipCrypto) return { score: 0.75, reason: T('detect.zipcrypto') };
    return null;
  },
});
