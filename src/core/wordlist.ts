/**
 * The shared wordlist engine used by every in-browser cracker (hash-crack, ntlm-crack,
 * shadow-crack, pdf-crack, zip-aes-crack, kerberos…).
 *
 * A wordlist is read as a STREAM straight from the Blob on disk: at most one chunk is in memory at
 * a time, so a 20 GB rockyou.txt costs almost nothing and never freezes the tab. The reader splits
 * on line breaks across chunk boundaries, handles .gz on the fly (DecompressionStream), reports
 * progress by bytes read, and stops the moment the caller signals a hit or the run is cancelled.
 *
 * This file runs in the tool worker. Nothing here touches the DOM.
 */
import { t } from '../i18n';
import { concatBytes, toHex } from '../lib/bytes';
import { ToolError } from './errors';
import type { WordlistFile } from './types';

export interface WordlistProgress {
  /** Compressed bytes read from the file so far. */
  bytesRead: number;
  /** Total file size in bytes (compressed, for a .gz). */
  bytesTotal: number;
  /** Candidate passwords tried so far (words from the list plus any built-ins/mangles). */
  tested: number;
  /** Milliseconds since the crack started. */
  elapsed: number;
}

export interface CrackOptions {
  /** Called at a throttled cadence (not every word) so a UI bar can advance. */
  onProgress?: (p: WordlistProgress) => void | Promise<void>;
  /** Stops cleanly when it fires (the worker is also terminated on cancel). */
  signal?: AbortSignal;
  /** Built-in candidates tried first (common passwords); the streamed list follows. */
  builtins?: Iterable<string>;
  /** Cheap variants of each candidate (capitalise, append a few digits…). */
  mangle?: (word: string) => Iterable<string>;
  /** Progress callback cadence in milliseconds. Default 200. */
  everyMs?: number;
}

const DEFAULT_EVERY_MS = 200;

/** True when the file name says gzip. The reader itself trusts the magic bytes, not the name. */
export const isGzipName = (name: string): boolean => /\.(gz|gzip)$/i.test(name);

function aborted(signal?: AbortSignal): boolean {
  return signal?.aborted ?? false;
}

/** A line that is not valid UTF-8 (rockyou.txt has thousands): read as Latin-1, raw bytes kept. */
export interface LegacyLine {
  text: string;
  raw: Uint8Array;
}
export type WordlistLine = string | LegacyLine;

const NL = 10;
const CR = 13;

/** Complete lines of a block of bytes, empty ones dropped. */
function splitLines(block: Uint8Array): WordlistLine[] {
  try {
    return new TextDecoder('utf-8', { fatal: true })
      .decode(block)
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l !== '');
  } catch {
    // At least one line is not UTF-8: decode line by line so that only those fall back.
    const latin1 = new TextDecoder('windows-1252');
    const out: WordlistLine[] = [];
    for (let from = 0; from < block.length;) {
      let to = block.indexOf(NL, from);
      if (to < 0) to = block.length;
      const raw = block.slice(from, to > from && block[to - 1] === CR ? to - 1 : to);
      from = to + 1;
      if (raw.length === 0) continue;
      const text = new TextDecoder('utf-8').decode(raw);
      out.push(text.includes('\ufffd') ? { text: latin1.decode(raw), raw } : text);
    }
    return out;
  }
}

/**
 * Yield every line of a streamed wordlist, lazily. Lines are trimmed of the trailing \r; empty
 * lines are skipped. Bytes are split on line breaks before decoding, so a multi-byte UTF-8
 * character split across two chunks is decoded correctly. Reports the compressed bytes consumed
 * through `onBytes`.
 */
export async function* streamLines(
  file: WordlistFile,
  signal?: AbortSignal,
  onBytes?: (bytesRead: number) => void,
): AsyncGenerator<WordlistLine> {
  const head = new Uint8Array(await file.blob.slice(0, 2).arrayBuffer());
  const gz = head[0] === 0x1f && head[1] === 0x8b;
  let source: ReadableStream<Uint8Array> = file.blob.stream();
  // Count compressed bytes (what we read from disk) before any decompression, so the bar tracks
  // the real file size even for a .gz.
  let bytesRead = 0;
  source = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytesRead += chunk.byteLength;
        onBytes?.(bytesRead);
        controller.enqueue(chunk);
      },
    }),
  );
  if (gz && typeof DecompressionStream !== 'undefined') {
    source = source.pipeThrough(
      new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    );
  }

  // Notepad and PowerShell save lists as UTF-16 with a byte-order mark.
  const utf16 = { fffe: 'utf-16le', feff: 'utf-16be' }[toHex(head)];
  if (utf16) {
    source = source
      .pipeThrough(new TextDecoderStream(utf16) as ReadableWritablePair<string, Uint8Array>)
      .pipeThrough(new TextEncoderStream());
  }

  const reader = source.getReader();
  let carry = new Uint8Array(0);
  try {
    for (;;) {
      if (aborted(signal)) return;
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch (e) {
        // A truncated or damaged .gz surfaces here as a bare TypeError.
        if (gz) throw new ToolError(t('core.wordlist.badGzip', { name: file.name }));
        throw e;
      }
      if (step.done) break;
      const data = concatBytes(carry, step.value);
      const end = data.lastIndexOf(NL) + 1;
      if (end > 0) yield* splitLines(data.subarray(0, end));
      carry = data.slice(end);
      // A single line longer than a safety cap is almost certainly a binary file, not a wordlist:
      // drop the runaway buffer rather than grow it without bound.
      if (carry.length > 1 << 20) carry = carry.slice(-(1 << 16));
    }
    yield* splitLines(carry);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export interface CrackResult {
  /** The password that matched, or null when the whole list was exhausted. */
  found: string | null;
  /** Total candidates tried. */
  tested: number;
  /** Milliseconds spent. */
  elapsed: number;
  /** True when the run was stopped (cancelled) before finishing. */
  stopped: boolean;
}

/**
 * Try candidates against `test(password)` until it returns true, over the built-in list then the
 * streamed wordlist (each optionally mangled). Reports progress on a timer, stops on a hit or on
 * the abort signal. `test` may be async (hashing in hash-wasm is sync, but AES/PBKDF2 is not).
 * For a list line that is not UTF-8, `test` runs a second time with the line's own bytes in `raw`:
 * the password may have been hashed as UTF-8 or in the list's encoding.
 */
export async function crackWordlist(
  file: WordlistFile | null,
  test: (password: string, raw?: Uint8Array) => boolean | Promise<boolean>,
  opts: CrackOptions = {},
): Promise<CrackResult> {
  const { onProgress, signal, builtins, mangle, everyMs = DEFAULT_EVERY_MS } = opts;
  const start = Date.now();
  let tested = 0;
  let bytesRead = 0;
  const bytesTotal = file?.size ?? 0;
  let lastReport = 0;
  const seen = new Set<string>();

  const report = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < everyMs) return;
    lastReport = now;
    await onProgress?.({ bytesRead, bytesTotal, tested, elapsed: now - start });
  };

  // One candidate and its mangled variants; returns the hit or null.
  const tryWord = async (word: string): Promise<string | null> => {
    if (!word) return null;
    const base = word.trim();
    // Verbatim first (a password may end with a space), then without the stray blanks.
    const variants = base === word || !base ? [word] : [word, base];
    if (mangle && base) variants.push(...mangle(base));
    for (const v of variants) {
      if (seen.has(v)) continue;
      seen.add(v);
      // The seen-set would grow without bound on a huge list: cap it, trading a few re-tests for
      // steady memory. Built-ins and recent words stay de-duplicated.
      if (seen.size > 1 << 20) seen.clear();
      tested++;
      if (await test(v)) return v;
      if ((tested & 0x3ff) === 0) {
        if (aborted(signal)) return null;
        await report();
      }
    }
    return null;
  };

  for (const w of builtins ?? []) {
    if (aborted(signal)) return { found: null, tested, elapsed: Date.now() - start, stopped: true };
    const hit = await tryWord(w);
    if (hit !== null) return { found: hit, tested, elapsed: Date.now() - start, stopped: false };
  }

  if (file) {
    for await (const line of streamLines(file, signal, (b) => (bytesRead = b))) {
      let hit = await tryWord(typeof line === 'string' ? line : line.text);
      if (hit === null && typeof line !== 'string' && (await test(line.text, line.raw))) {
        hit = line.text;
      }
      if (hit !== null) {
        await report(true);
        return { found: hit, tested, elapsed: Date.now() - start, stopped: false };
      }
    }
  }

  const stopped = aborted(signal);
  await report(true);
  return { found: null, tested, elapsed: Date.now() - start, stopped };
}
