import { describe, expect, it } from 'vitest';
import type { Output } from '../../core/types';
import { resultToText } from '../../core/result-text';
import tool from './case-stego';

const DEF = { letters: 'ascii', width: '8', msb: true };
const run = (text: string, opts: Partial<typeof DEF> = {}) =>
  resultToText(tool.run(text as never, { ...DEF, ...opts } as never) as Output[]);

/** Encode a message in the case of a carrier (uppercase = 1 by default), msb-first. */
function encode(msg: string, carrier: string, upperIsOne = true): string {
  let bits = '';
  for (const b of new TextEncoder().encode(msg)) bits += b.toString(2).padStart(8, '0');
  let out = '';
  let bi = 0;
  for (const ch of carrier) {
    if (/[A-Za-z]/.test(ch) && bi < bits.length) {
      const one = bits[bi] === '1';
      out += (one ? upperIsOne : !upperIsOne) ? ch.toUpperCase() : ch.toLowerCase();
      bi++;
    } else out += ch;
  }
  return out;
}

const CARRIER =
  'the lazy red fox naps by an old gate while two calm owls hum softly over the quiet meadow at dawn';

describe('case-stego', () => {
  it('decodes a message hidden with uppercase = 1', () => {
    const text = encode('ftf_case', CARRIER);
    expect(run(text)).toContain('ftf_case');
  });

  it('decodes the inverted convention (uppercase = 0)', () => {
    const text = encode('bit0up', CARRIER, false);
    expect(run(text)).toContain('bit0up');
  });

  it('reads the example (hi)', () => {
    expect(run('tHE lAzy reD FoX naPs by an old gate while two calm owls hum softly')).toContain(
      'hi',
    );
  });

  it('refuses a text with too few cased letters', () => {
    expect(() => tool.run('a1 b2 c3' as never, { ...DEF } as never)).toThrow();
  });

  it('decodes 7-bit ASCII packing when asked', () => {
    // encode with 7-bit words
    let bits = '';
    for (const b of new TextEncoder().encode('Zap'))
      bits += (b & 0x7f).toString(2).padStart(7, '0');
    let out = '';
    let bi = 0;
    for (const ch of CARRIER + CARRIER) {
      if (/[A-Za-z]/.test(ch) && bi < bits.length) {
        out += bits[bi] === '1' ? ch.toUpperCase() : ch.toLowerCase();
        bi++;
      } else out += ch;
    }
    expect(run(out, { width: '7' })).toContain('Zap');
  });
});
