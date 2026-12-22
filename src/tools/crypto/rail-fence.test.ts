import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import { resultToText } from '../../core/result-text';
import type { ToolResult } from '../../core/types';
import tool, { railFenceDecrypt, railFenceEncrypt } from './rail-fence';
import { PROSE_A } from './_sample-text';

const run = (text: string, options: Partial<Parameters<typeof tool.run>[1]>): ToolResult =>
  tool.run(text, { mode: 'brute', rails: 3, offset: 0, ...options }) as ToolResult;

describe('rail fence', () => {
  it('matches the classic 3-rail vector', () => {
    expect(railFenceEncrypt('WEAREDISCOVEREDFLEEATONCE', 3)).toBe('WECRLTEERDSOEEFEAOCAIVDEN');
    expect(railFenceDecrypt('WECRLTEERDSOEEFEAOCAIVDEN', 3)).toBe('WEAREDISCOVEREDFLEEATONCE');
  });

  it('writes the zigzag the textbook way', () => {
    // H . . . O . . . L      rails read: HOL / ELWRD / LO
    // . E . L . W . R .
    // . . L . . . O . D
    expect(railFenceEncrypt('HELLOWORLD', 3)).toBe('HOLELWRDLO');
  });

  it('round-trips for many rail counts and offsets', () => {
    const msg = 'flag{Round-trip, with spaces & ünïcode ✓}';
    for (let rails = 2; rails <= 12; rails++) {
      for (let offset = 0; offset < 2 * (rails - 1) + 2; offset++) {
        expect(railFenceDecrypt(railFenceEncrypt(msg, rails, offset), rails, offset)).toBe(msg);
      }
    }
  });

  it('leaves the text alone when there are at least as many rails as characters', () => {
    expect(railFenceEncrypt('abc', 3)).toBe('abc');
    expect(railFenceDecrypt('abc', 9)).toBe('abc');
  });

  it('brute-forces the rail count on real English text', () => {
    for (const rails of [2, 4, 7]) {
      const out = resultToText(run(railFenceEncrypt(PROSE_A, rails), {}));
      // Neighbouring offsets only move a few characters at the ends, so check the body.
      expect(out).toContain(`Best guess · ${rails} rails, offset `);
      expect(out).toContain(PROSE_A.slice(20, 400));
    }
  });

  it('brute-forces a non-zero offset', () => {
    const out = resultToText(run(railFenceEncrypt(PROSE_A, 5, 3), {}));
    expect(out).toContain('Best guess · 5 rails, offset ');
    expect(out).toContain(PROSE_A.slice(20, 400));
  });

  it('lists the exact plaintext among the top candidates for a shifted zigzag', () => {
    const msg = 'meet me behind the old mill at midnight';
    const out = resultToText(run(railFenceEncrypt(msg, 4, 2), {}));
    expect(out).toContain('4\t2\t');
    expect(out).toContain(msg);
  });

  it('brute-forces a short flag', () => {
    const cipher = railFenceEncrypt('flag{rail_fence_changes_the_order}', 3);
    const out = resultToText(run(cipher, {}));
    expect(out).toContain('Best guess · 3 rails, offset 0');
    expect(out).toContain('flag{rail_fence_changes_the_order}');
  });

  it('points to the Columnar transposition tool only when no zigzag reads', () => {
    const zigzag = resultToText(run(railFenceEncrypt(PROSE_A, 4), {}));
    expect(zigzag).not.toContain('Columnar transposition');
    // A columnar transposition (key 3 1 4 2) of the same text is no zigzag.
    const letters = [...PROSE_A.slice(0, 300).replace(/[^A-Za-z]/g, '')];
    const columns = [1, 3, 0, 2].flatMap((c) => letters.filter((_, i) => i % 4 === c)).join('');
    const other = resultToText(run(columns, {}));
    expect(other).toContain(
      'Columnar transposition covers columns, routes, spirals and the scytale.',
    );
  });

  it('rejects bad parameters and tiny input', () => {
    expect(() => run('abcdef', { mode: 'decrypt', rails: 1 })).toThrow(ToolError);
    expect(() => run('abcdef', { mode: 'encrypt', rails: 2.5 })).toThrow(ToolError);
    expect(() => run('abcdef', { mode: 'decrypt', rails: 3, offset: -1 })).toThrow(ToolError);
    expect(() => run('abc', {})).toThrow(/at least 4/);
  });
});

// Wikipedia's 3-rail example, pasted with the line break a terminal or file adds.
describe('rail fence paste', () => {
  it('ignores a trailing line break and a BOM', () => {
    const out = run('\uFEFFWECRLTEERDSOEEFEAOCAIVDEN\r\n', { mode: 'decrypt' });
    expect(out[0]).toMatchObject({ value: 'WEAREDISCOVEREDFLEEATONCE' });
  });
});

// Every rail and offset is a candidate: scoring each on the whole of a long text took a minute.
describe('rail fence on a long text', () => {
  it('still finds the rails quickly', () => {
    const plain = PROSE_A.replace(/[^A-Za-z]/g, '').repeat(Math.ceil(9000 / PROSE_A.length));
    const out = run(railFenceEncrypt(plain, 7), {});
    expect(out[0]).toMatchObject({ value: plain });
  }, 20_000);
});
