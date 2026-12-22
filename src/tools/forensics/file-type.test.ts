import { gzipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { Output } from '../../core/types';
import { latin1Encode } from '../../lib/bytes';
import { buildZip } from './_fixtures';
import fileType from './file-type';

const run = (bytes: Uint8Array, name?: string) =>
  Promise.resolve(fileType.run({ bytes, name }, {} as never)) as Promise<Output[]>;
const notes = (out: Output[]) => out.flatMap((o) => (o.type === 'note' ? [o.text] : []));

describe('file type: PDF cross-link', () => {
  it('points at the PDF analyzer for a PDF, and only for a PDF', async () => {
    const pdf = await run(latin1Encode('%PDF-1.7\n%%EOF\n'), 'a.pdf');
    expect(notes(pdf)).toContain(
      'This is a PDF. The PDF analyzer lists its objects, revisions, hidden text, scripts and embedded files.',
    );
    const png = await run(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(notes(png).some((n) => n.includes('PDF analyzer'))).toBe(false);
  });
});

describe('file type: extensions and ZIP flavours', () => {
  const zip = (...names: string[]) => buildZip(names.map((name) => ({ name, data: strToU8('x') })));
  const wrong = async (bytes: Uint8Array, name: string) =>
    notes(await run(bytes, name)).filter((n) => n.includes('does not match'));
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

  it('accepts the usual extensions of a format', async () => {
    expect(await wrong(jpeg, 'photo.jpeg')).toEqual([]);
    expect(await wrong(zip('[Content_Types].xml', 'word/document.xml'), 'a.docx')).toEqual([]);
    expect(await wrong(zip('AndroidManifest.xml'), 'app.apk')).toEqual([]);
    expect(await wrong(gzipSync(strToU8('x')), 'pack.tgz')).toEqual([]);
    expect(await wrong(latin1Encode('SQLite format 3\0'), 'places.db')).toEqual([]);
    expect(await wrong(latin1Encode('\x7fELF\x02\x01\x01'), 'libc.so')).toEqual([]);
    expect(await wrong(latin1Encode('#!/usr/bin/env python3\n'), 'solve.py')).toEqual([]);
  });

  it('still reports a disguised file', async () => {
    expect(await wrong(jpeg, 'notes.txt')).toHaveLength(1);
    expect(await wrong(zip('a.txt'), 'photo.jpeg')).toHaveLength(1);
    expect(await wrong(latin1Encode('<!DOCTYPE html><p>404'), 'flag.png')).toHaveLength(1);
  });

  it('reads the flavour from entry names, not from any "xl/" in the data', async () => {
    const kind = async (b: Uint8Array) =>
      (await run(b))
        .flatMap((o) => (o.type === 'kv' ? o.entries : []))
        .find(([k]) => k === 'ZIP flavour')?.[1];
    expect(await kind(zip('xl/workbook.xml'))).toBe('Excel workbook (xlsx)');
    const plain = buildZip([{ name: 'noise.bin', data: strToU8('..xl/..ppt/..word/'), method: 0 }]);
    expect(await kind(plain)).toBeUndefined();
  });
});
