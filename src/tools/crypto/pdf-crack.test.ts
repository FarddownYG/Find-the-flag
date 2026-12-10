import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import { buildEncryptedPassword, buildEncryptedRc4 } from '../forensics/_pdf-fixtures';
import { utf8Encode } from '../../lib/bytes';
import tool from './pdf-crack';

const wlFile = (bytes: Uint8Array) => {
  const blob = new Blob([bytes as BlobPart]);
  return { blob, name: 'wl.txt', size: blob.size, gz: false };
};
const NO = { crack: false, wordlist: null };
const run = async (
  bytes: Uint8Array,
  opts: { crack: boolean; wordlist: ReturnType<typeof wlFile> | null } = NO,
) => resultToText(await tool.run({ bytes, name: 'test.pdf' }, opts));

describe('pdf-crack tool', () => {
  it('builds the $pdf$ hash and hashcat mode for an RC4-128 PDF', async () => {
    const r = await run(buildEncryptedRc4(), NO);
    expect(r).toContain('$pdf$2*3*128*');
    expect(r).toContain('hashcat -m 10500');
    // Standard handler fields: 16-byte file ID, 32-byte U and O follow.
    expect(r).toMatch(/\*16\*[0-9a-f]{32}\*32\*[0-9a-f]{64}\*32\*[0-9a-f]{64}/);
  });

  it('opens the empty-user-password PDF without a wordlist', async () => {
    const r = await run(buildEncryptedRc4(), { crack: true, wordlist: null });
    expect(r.toLowerCase()).toContain('empty');
  });

  it('cracks a weak user password from the wordlist and confirms it', async () => {
    // Fixture user password is "demo123".
    const wl = utf8Encode('letmein\ndemo123\nhunter2\n');
    const r = await run(buildEncryptedPassword(), {
      crack: true,
      wordlist: wlFile(wl),
    });
    expect(r).toContain('demo123');
  });

  it('rejects a PDF with no encryption', async () => {
    const plain = utf8Encode(
      '%PDF-1.4\n1 0 obj<< /Type /Catalog >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF',
    );
    await expect(tool.run({ bytes: plain, name: 'x.pdf' }, NO)).rejects.toThrow();
  });
});
