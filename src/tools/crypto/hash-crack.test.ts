import { createMD5, createSHA1, createSHA256 } from 'hash-wasm';
import { describe, expect, it } from 'vitest';
import type { Output, WordlistFile } from '../../core/types';
import tool from './hash-crack';
import { resultToText } from '../../core/result-text';

const run = (text: string, options: Record<string, unknown> = {}): Promise<Output[]> =>
  Promise.resolve(
    tool.run(text, { algo: 'auto', crack: true, wordlist: null, ...options } as never),
  ) as Promise<Output[]>;

const wl = (words: string[]): WordlistFile => {
  const blob = new Blob([words.join('\n')]);
  return { blob, name: 'w.txt', size: blob.size, gz: false };
};

describe('hash-crack', () => {
  it('cracks a raw MD5 from the built-in list', async () => {
    const h = await createMD5();
    h.init();
    h.update('password');
    const out = await run(h.digest('hex'));
    expect(resultToText(out)).toContain('password');
  });

  it('cracks an accented password from a Latin-1 list, hashed either way', async () => {
    const blob = new Blob([Uint8Array.of(0x78, 0x0a, 0x5a, 0x71, 0x39, 0xe9, 0x0a)]); // "x\nZq9é\n"
    const list = { blob, name: 'w.txt', size: blob.size, gz: false };
    // Python: hashlib.md5('Zq9é'.encode('utf-8')) and hashlib.md5('Zq9é'.encode('latin-1'))
    for (const h of ['3bb02c4255f9f166ca45a8c86a73a3d8', '3d9f4abad626b878a187db15fdbd83cf']) {
      expect(resultToText(await run(h, { wordlist: list }))).toContain('Password: Zq9é');
    }
  });

  it('cracks MD5, SHA-1 and SHA-256 from a supplied wordlist', async () => {
    const mk = async (f: Awaited<ReturnType<typeof createMD5>>, s: string) => {
      f.init();
      f.update(s);
      return f.digest('hex');
    };
    const secret = 'ftf_s3cr3t';
    const md5 = await mk(await createMD5(), secret);
    const sha1 = await mk(await createSHA1(), secret);
    const sha256 = await mk(await createSHA256(), secret);
    const out = await run(`${md5}\n${sha1}\n${sha256}`, { wordlist: wl(['nope', secret]) });
    const text = resultToText(out);
    expect(text).toContain('ftf_s3cr3t');
    expect(text).toContain('Cracked 3 of 3');
  });

  it('exports the hashcat mode without cracking', async () => {
    const out = await run('5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8', { crack: false });
    expect(resultToText(out)).toContain('hashcat -m 100');
  });

  it('refuses a non-hash', async () => {
    await expect(run('not a hash at all')).rejects.toThrow();
  });
});
