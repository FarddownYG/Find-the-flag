import { describe, expect, it } from 'vitest';
import { crackWordlist, isGzipName, streamLines } from './wordlist';
import type { WordlistFile } from './types';

const wl = (text: string, name = 'w.txt'): WordlistFile => {
  const blob = new Blob([text]);
  return { blob, name, size: blob.size, gz: false };
};

const collect = async (f: WordlistFile): Promise<string[]> => {
  const out: string[] = [];
  for await (const line of streamLines(f)) out.push(line);
  return out;
};

describe('streamLines', () => {
  it('splits on \\n and \\r\\n, skips empty lines, keeps the last unterminated line', async () => {
    expect(await collect(wl('a\nb\r\n\nc'))).toEqual(['a', 'b', 'c']);
    expect(await collect(wl('one\ntwo\n'))).toEqual(['one', 'two']);
  });

  it('handles a line split across chunk boundaries (large content)', async () => {
    const words = Array.from({ length: 5000 }, (_, i) => `word${i}`);
    expect(await collect(wl(words.join('\n')))).toEqual(words);
  });

  it('stops when the signal is aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const out: string[] = [];
    for await (const line of streamLines(wl('a\nb\nc'), ac.signal)) out.push(line);
    expect(out).toEqual([]);
  });
});

describe('crackWordlist', () => {
  it('finds a word from the streamed list and reports it', async () => {
    const res = await crackWordlist(wl('alpha\nbravo\ncharlie'), (p) => p === 'bravo');
    expect(res.found).toBe('bravo');
    expect(res.stopped).toBe(false);
  });

  it('tries built-ins before the list, and returns null when nothing matches', async () => {
    const tried: string[] = [];
    const res = await crackWordlist(
      wl('x\ny'),
      (p) => {
        tried.push(p);
        return false;
      },
      { builtins: ['b1', 'b2'] },
    );
    expect(res.found).toBe(null);
    expect(tried.slice(0, 2)).toEqual(['b1', 'b2']);
    expect(tried).toContain('x');
  });

  it('reports progress bytes while reading', async () => {
    let seen = 0;
    await crackWordlist(wl('a\nb\nc\n'), () => false, {
      onProgress: (p) => {
        seen = p.tested;
      },
      everyMs: 0,
    });
    expect(seen).toBeGreaterThan(0);
  });
});

describe('isGzipName', () => {
  it('spots .gz', () => {
    expect(isGzipName('rockyou.txt.gz')).toBe(true);
    expect(isGzipName('rockyou.txt')).toBe(false);
  });
});
