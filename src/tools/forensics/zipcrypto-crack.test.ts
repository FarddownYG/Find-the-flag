import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import { ToolError } from '../../core/errors';
import tool, { typedPlaintext } from './zipcrypto-crack';

const sample = (n: string) => new Uint8Array(readFileSync(`public/samples/${n}`));
const fileInput = (n: string) => ({ bytes: sample(n), name: n });
const bytesInput = (n: string) => ({ bytes: sample(n), name: n });

interface Opts {
  crack: boolean;
  wordlist: { bytes: Uint8Array; name: string } | null;
  known: { bytes: Uint8Array; name: string } | null;
  knownText: string;
  plaintextArchive: { bytes: Uint8Array; name: string } | null;
  offset: number;
  reEmit: boolean;
}
const DEFAULTS: Opts = {
  crack: true,
  wordlist: null,
  known: null,
  knownText: '',
  plaintextArchive: null,
  offset: 0,
  reEmit: true,
};

async function run(zip: string, opts: Partial<typeof DEFAULTS> = {}): Promise<string> {
  const out = await tool.run(bytesInput(zip) as never, { ...DEFAULTS, ...opts } as never);
  return resultToText(out);
}

describe('zipcrypto-crack', () => {
  it('cracks a STORED ZipCrypto archive from a known file (CRC-confirmed)', async () => {
    const text = await run('zipcrack-stored.zip', { known: fileInput('zipcrack-note.txt') });
    expect(text).toContain('FTF{zipcrypto_known_plaintext}');
  }, 60000);

  it('cracks from a typed known plaintext (escapes, CRC-confirmed)', async () => {
    const note = new TextDecoder().decode(sample('zipcrack-note.txt'));
    const typed = note.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
    expect(typedPlaintext(typed)).toEqual(sample('zipcrack-note.txt'));
    const text = await run('zipcrack-stored.zip', { knownText: typed });
    expect(text).toContain('FTF{zipcrypto_known_plaintext}');
  }, 60000);

  it('typed plaintext: escapes and a wrong guess caught by the CRC', async () => {
    expect(Array.from(typedPlaintext('a\\n\\t\\x41\\\\é'))).toEqual([
      97, 10, 9, 0x41, 92, 0xc3, 0xa9,
    ]);
    await expect(
      run('zipcrack-stored.zip', { knownText: '$em-base: 16px !default;\\n' }),
    ).rejects.toThrow(/CRC|crc/);
  });

  it('cracks a DEFLATE ZipCrypto archive from a plaintext archive', async () => {
    const text = await run('zipcrack-deflate.zip', {
      plaintextArchive: fileInput('zipcrack-deflate-plain.zip'),
    });
    expect(text).toContain('FTF{deflate_plaintext_archive}');
  }, 60000);

  it('an AES-only archive gets a warning, not the red error of a failed run', async () => {
    const out = await tool.run(bytesInput('zipcrack-aes.zip') as never, DEFAULTS as never);
    const levels = out.flatMap((o) => (o.type === 'note' ? [o.level] : []));
    expect(levels).toEqual(['warn', 'warn']);
  });

  it('detects WinZip AES and refuses to attack it', async () => {
    const text = await run('zipcrack-aes.zip', { known: fileInput('zipcrack-note.txt') });
    expect(text).toContain('AES');
    expect(text).not.toContain('key0');
  });

  it('rejects a wrong plaintext with an explicit CRC error (no crash)', async () => {
    const wrong = sample('zipcrack-note.txt');
    wrong[20] = wrong[20]! ^ 0x01; // flip one byte
    await expect(
      tool.run(
        bytesInput('zipcrack-stored.zip') as never,
        {
          ...DEFAULTS,
          known: { bytes: wrong, name: 'wrong.txt' },
        } as never,
      ),
    ).rejects.toBeInstanceOf(ToolError);
  });

  it('refuses fewer than 12 known bytes', async () => {
    const eight = sample('zipcrack-note.txt').subarray(0, 8);
    await expect(
      tool.run(
        bytesInput('zipcrack-stored.zip') as never,
        {
          ...DEFAULTS,
          known: { bytes: eight, name: 'eight.txt' },
        } as never,
      ),
    ).rejects.toThrow();
  });

  it('with no known plaintext, lists the entries and explains how to supply it', async () => {
    const text = await run('zipcrack-stored.zip', { crack: false });
    expect(text).toContain('ZipCrypto');
    expect(text.toLowerCase()).toContain('crc');
    expect(text).not.toContain('key0');
  });

  it('cracks a weak password with the built-in wordlist, no known plaintext (CRC-confirmed)', async () => {
    const text = await run('zipcrack-password.zip');
    expect(text).toContain('FTF{zipcrypto_password_attack}');
    expect(text).toContain('infected');
  }, 60000);

  it('finds a weak password supplied in a custom wordlist', async () => {
    const wordlist = new TextEncoder().encode('nope1\nnope2\ninfected\nnope3\n');
    const text = await run('zipcrack-password.zip', {
      wordlist: { bytes: wordlist, name: 'wl.txt' },
    });
    expect(text).toContain('FTF{zipcrypto_password_attack}');
  }, 60000);

  it('no false positive: an unknown password yields no match and exports the $pkzip2$ hash', async () => {
    const text = await run('zipcrack-deflate.zip');
    expect(text).not.toContain('key0');
    expect(text).not.toContain('FTF{');
    expect(text).toContain('$pkzip2$');
    expect(text).toContain('$/pkzip2$');
    expect(text.toLowerCase()).toContain('zip2john');
  }, 60000);
});
