import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Output } from '../../core/types';
import { resultToText } from '../../core/result-text';
import tool from './letter-digit';

const DEF = { expect: '', pattern: '', layers: true };
const runRaw = (text: string, opts: Partial<typeof DEF> = {}) =>
  tool.run(text as never, { ...DEF, ...opts } as never) as Output[];
const run = (text: string, opts: Partial<typeof DEF> = {}) => resultToText(runRaw(text, opts));

/**
 * Independent reference encoder (written from the challenge's description, not from the
 * decoder): byte -> letter 'A' + base + tens, digit = units; `layout` places the letters (L)
 * and digits (D) of a block, letter i paired with digit `pair[i]`.
 */
function encode(bytes: Uint8Array, layout = 'LLDD', base = 0, pair = [0, 1]): string[] {
  const k = layout.length / 2;
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += k) {
    const letters: string[] = [];
    const digits: string[] = new Array<string>(k);
    for (let j = 0; j < k; j++) {
      const b = bytes[i + j] ?? 0x20;
      letters.push(String.fromCharCode(65 + Math.floor(b / 10) - base));
      digits[pair[j]!] = String(b % 10);
    }
    let li = 0;
    let di = 0;
    out.push([...layout].map((c) => (c === 'L' ? letters[li++] : digits[di++])).join(''));
  }
  return out;
}
const enc = (s: string) => new TextEncoder().encode(s);
const recordLines = (ids: string[]) =>
  ids.map((id, i) => `<row ref="${id}" n="${i}" note="row ${i % 10}, ok" />`).join('\n');

describe('letter-digit', () => {
  it('finds LLDD, A = 0 in id fields among dates and words', () => {
    const msg = '<html><body><p>FTF{block_code}</p></body></html>';
    const out = run(recordLines(encode(enc(msg))));
    expect(out).toContain('FTF{block_code}');
    expect(out).toContain('LLDD, A = 0, (L1,D1) (L2,D2)');
  });

  it('peels a nested layer: div ids inside the decoded HTML are a ZIP', () => {
    const inner = zipSync({ 'inner.xml': enc('<items>FTF{nested_zip}</items>') });
    const divIds = [];
    for (let i = 0; i < inner.length; i += 40)
      divIds.push(encode(inner.subarray(i, i + 40)).join(''));
    const html = `<html><body><p>Record dump v2</p>\n${divIds
      .map((id) => `<div id="${id}"> user | example.org | aa11 </div>`)
      .join('\n')}</body></html>`;
    // An even length keeps the last LLDD block whole.
    const padded = html.length % 2 ? html + '\n' : html;
    const raw = runRaw(recordLines(encode(enc(padded))));
    const files = raw.filter((o) => o.type === 'bytes');
    expect(files).toHaveLength(2);
    const zip = files[1]!.type === 'bytes' ? files[1]!.value : new Uint8Array();
    expect(Array.from(zip.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Array.from(zip.subarray(0, inner.length))).toEqual(Array.from(inner));
    expect(resultToText(raw)).toContain('ZIP');
  });

  it('decodes a regex-selected stream with separators into a JPEG', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const codes = encode(jpeg);
    const xml = `<item name="ITEM" codes="|${codes.slice(0, 3).join('|')}|"/>\n<item name="NEXT" codes="|${codes.slice(3).join('|')}|"/>`;
    const out = run(xml, { pattern: 'codes="([^"]*)"' });
    expect(out).toMatch(/JPEG/);
  });

  it('solves other layouts and A = 1 (LDLD, swapped pairs, 3 letters)', () => {
    const msg = 'FTF{other_layout_ok}';
    expect(run(encode(enc(msg), 'LDLD', 1).join(' '))).toContain(msg);
    expect(run(encode(enc(msg), 'LLDD', 0, [1, 0]).join(' '))).toContain(msg);
    expect(run(encode(enc(msg + 'xx'), 'DLLDLD', 0, [2, 0, 1]).join(','))).toContain(msg);
  });

  it('an expected plaintext (hex or text) picks the scheme', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    expect(run(encode(bytes).join(' '), { expect: '89504E47' })).toContain('LLDD, A = 0');
    expect(
      run(encode(enc('hello world, this is plain'), 'LDLD').join(' '), { expect: 'hello' }),
    ).toContain('hello world');
  });

  it('says so when nothing makes sense, and refuses text without blocks', () => {
    expect(() => run('just some prose with no codes at all')).toThrow();
    const out = run('AB12 CD34 EF56 GH78 IJ90 KL13 MN57 OP91');
    expect(out).toMatch(/No scheme gives/);
  });

  it('runs its example', () => {
    const ex = tool.examples[0]!;
    expect(run(ex.input as string)).toContain(ex.expect);
  });
});
