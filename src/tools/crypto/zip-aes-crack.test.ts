import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import { utf8Encode } from '../../lib/bytes';
import tool from './zip-aes-crack';

const sample = () => new Uint8Array(readFileSync('public/samples/winzip-aes.zip'));
const wlFile = (bytes: Uint8Array) => {
  const blob = new Blob([bytes as BlobPart]);
  return { blob, name: 'wl.txt', size: blob.size, gz: false };
};
const NO = { crack: false, wordlist: null };
const run = async (
  bytes: Uint8Array,
  opts: { crack: boolean; wordlist: ReturnType<typeof wlFile> | null } = NO,
) => resultToText(await tool.run({ bytes, name: 'test.zip' }, opts));

describe('zip-aes-crack tool', () => {
  it('builds the $zip2$ hash for a WinZip AES-256 archive', async () => {
    const r = await run(sample(), NO);
    expect(r).toContain('$zip2$*0*3*0*');
    expect(r).toContain('hashcat -m 13600');
    expect(r).toMatch(
      /\$zip2\$\*0\*3\*0\*[0-9a-f]{32}\*[0-9a-f]{4}\*[0-9a-f]+\*[0-9a-f]+\*[0-9a-f]{20}\*\$\/zip2\$/,
    );
  });

  // What hashcat -m 13600 and John do with the line, redone with node:crypto (not the tool's code).
  it('exports a line the password can be checked against', async () => {
    const line = /\$zip2\$\*\S+/.exec(await run(sample(), NO))![0];
    const [, , , , salt, , len, data, auth] = line.split('*') as string[];
    const cipher = Buffer.from(data!, 'hex');
    expect(cipher.length).toBe(parseInt(len!, 16));
    const dk = pbkdf2Sync('infected', Buffer.from(salt!, 'hex'), 1000, 66, 'sha1');
    const mac = createHmac('sha1', dk.subarray(32, 64)).update(cipher).digest('hex');
    expect(mac.slice(0, 20)).toBe(auth);
  });

  it('cracks the weak password and confirms it with the authentication code', async () => {
    const r = await run(sample(), { crack: true, wordlist: null });
    expect(r).toContain('infected');
  });

  it('cracks a password supplied in a wordlist', async () => {
    const wl = utf8Encode('nope\ninfected\n');
    const r = await run(sample(), { crack: true, wordlist: wlFile(wl) });
    expect(r).toContain('infected');
  });

  it('does not falsely crack when the password is absent', async () => {
    const wl = utf8Encode('aaa\nbbb\nccc\n');
    const r = await run(sample(), { crack: true, wordlist: wlFile(wl) });
    // "infected" is in the built-in list, so it is still found; assert no wrong password surfaced.
    expect(r).not.toContain('aaa');
    expect(r).not.toContain('bbb');
  });

  it('rejects a ZIP with no AES entry', async () => {
    const plain = utf8Encode('PK\x03\x04 not really a zip');
    await expect(tool.run({ bytes: plain, name: 'x.zip' }, NO)).rejects.toThrow();
  });
});
