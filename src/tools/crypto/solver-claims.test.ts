import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import type { ToolResult } from '../../core/types';
import columnar from './columnar';
import substitution from './substitution';

// French plaintext, enciphered outside FTF: the English solvers cannot read it and must not say
// they did. Substitution: A..Z -> QWERTYUIOPASDFGHJKLZXCVBNM.
const FRENCH =
  'Le port etait calme ce matin quand le vieux pecheur descendit vers son bateau. Il avait mal ' +
  'dormi parce qu un message etrange etait arrive pendant la nuit, glisse sous sa porte par ' +
  'quelqu un qui ne voulait pas etre vu.';
const KEY = 'QWERTYUIOPASDFGHJKLZXCVBNM';
const encrypted = FRENCH.replace(/[a-z]/gi, (c) => KEY[c.toUpperCase().charCodeAt(0) - 65]!);

describe('solver claims on French text', () => {
  it('substitution does not claim the result reads like English', () => {
    const out = resultToText(
      substitution.run(encrypted, { mode: 'solve', direction: 'decrypt', key: '' }) as ToolResult,
    );
    expect(out).not.toContain('The result reads like English');
    expect(out).toContain('does not read like English');
  });

  it('columnar does not claim the result reads like English', () => {
    // 60 letters, key CARGO (columns read 2nd, 1st, 4th, 3rd, 5th).
    const plain = FRENCH.toUpperCase()
      .replace(/[^A-Z]/g, '')
      .slice(0, 60);
    const cipher = [1, 0, 3, 2, 4]
      .map((col) => [...plain].filter((_, i) => i % 5 === col).join(''))
      .join('');
    const options = Object.fromEntries(
      Object.entries(columnar.options!).map(([name, o]) => [
        name,
        (o as { default: unknown }).default,
      ]),
    );
    const out = resultToText(
      columnar.run(cipher, { ...options, mode: 'solve' } as never) as ToolResult,
    );
    expect(out).not.toContain('The best result reads like English.');
  });
});
