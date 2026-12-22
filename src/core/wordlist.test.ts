import { describe, expect, it } from 'vitest';
import { crackWordlist, isGzipName, streamLines, type WordlistLine } from './wordlist';
import { ToolError } from './errors';
import type { WordlistFile } from './types';

const wl = (text: string, name = 'w.txt'): WordlistFile => {
  const blob = new Blob([text]);
  return { blob, name, size: blob.size, gz: false };
};

const collect = async (f: WordlistFile): Promise<WordlistLine[]> => {
  const out: WordlistLine[] = [];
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
    const out: WordlistLine[] = [];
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

describe('wordlists as found in the wild', () => {
  const file = (bytes: Uint8Array, name = 'w.txt'): WordlistFile => {
    const blob = new Blob([bytes as BlobPart]);
    return { blob, name, size: blob.size, gz: isGzipName(name) };
  };
  const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
  // Python: gzip.compress(b"foo\nZq9gz\n", mtime=0)
  const GZ = hex('1f8b08000000000002ff4bcbcfe78a2ab44cafe202006f4f0b8d0a000000');

  it('tries a line with a trailing space verbatim, then trimmed', async () => {
    expect((await crackWordlist(wl('a\npass \n'), (p) => p === 'pass ')).found).toBe('pass ');
    expect((await crackWordlist(wl('a\npass \n'), (p) => p === 'pass')).found).toBe('pass');
  });

  it('reads a Latin-1 line as text and also offers its raw bytes', async () => {
    const list = file(hex('666f6f0a636166e90d0a6261720a')); // "foo\ncaf\xe9\r\nbar\n"
    expect((await crackWordlist(list, (p) => p === 'café')).found).toBe('café');
    const seen: number[][] = [];
    await crackWordlist(list, (_, raw) => {
      if (raw) seen.push([...raw]);
      return false;
    });
    expect(seen).toEqual([[0x63, 0x61, 0x66, 0xe9]]);
  });

  it('goes by the gzip magic, not by the file name', async () => {
    expect(await collect(file(GZ, 'rockyou.txt'))).toEqual(['foo', 'Zq9gz']);
    expect(await collect(file(hex('666f6f0a626172'), 'rockyou.txt.gz'))).toEqual(['foo', 'bar']);
  });

  it('reads a UTF-16 list (byte-order mark ff fe)', async () => {
    expect(await collect(file(hex('fffe66006f006f000d000a00e9000a00')))).toEqual(['foo', 'é']);
  });

  it('names the problem when the gzip is truncated', async () => {
    await expect(collect(file(GZ.slice(0, -6), 'w.gz'))).rejects.toThrow(ToolError);
  });
});

describe('isGzipName', () => {
  it('spots .gz', () => {
    expect(isGzipName('rockyou.txt.gz')).toBe(true);
    expect(isGzipName('rockyou.txt')).toBe(false);
  });
});
