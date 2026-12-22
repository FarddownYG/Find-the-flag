import { describe, expect, it } from 'vitest';
import { B64URL, fromBase64, looksLikeText, toBase64, utf8Encode } from './bytes';

describe('base64 helpers', () => {
  const bytes = new Uint8Array([0xfb, 0xff, 0xfe, 0x01]);

  it('encodes standard, padded', () => {
    expect(toBase64(bytes)).toBe('+//+AQ==');
  });

  it('encodes URL-safe, unpadded (JWT style)', () => {
    expect(toBase64(bytes, B64URL, false)).toBe('-__-AQ');
    expect(toBase64(utf8Encode('{"alg":"none"}'), B64URL, false)).toBe('eyJhbGciOiJub25lIn0');
  });

  it('decodes standard and URL-safe, padded or not', () => {
    for (const s of ['+//+AQ==', '+//+AQ', '-__-AQ==', '-__-AQ']) {
      expect([...fromBase64(s)]).toEqual([...bytes]);
    }
  });
});

describe('looksLikeText', () => {
  it('is true for text in any script', () => {
    for (const s of ['flag{ok}', 'flag{snow☃}', 'Привет, мир', '你好', 'नमस्ते', 'a\tb\r\nc'])
      expect(looksLikeText(utf8Encode(s))).toBe(true);
    expect(looksLikeText(utf8Encode('я'.repeat(70000)))).toBe(true); // cut in a character
  });

  it('is false for binary data', () => {
    for (const b of [[], [0x89, 0x50, 0x4e, 0x47], [0, 0, 0, 65], [0x66, 0xff], [1, 2, 3, 4]])
      expect(looksLikeText(new Uint8Array(b))).toBe(false);
  });
});
