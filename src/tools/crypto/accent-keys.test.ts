import { describe, expect, it } from 'vitest';
import { parseLetterKey } from './_classical';
import { HILL_ALPHABETS, isParsed, parseKey } from './_hill';
import { keyedSquare } from './_square';
import { trifidGrid } from './_bifid';
import { buildSquare } from './polybius';

// A French key typed with its accents must be the same key as without them: A=0, so CLE = 2 11 4.
describe('accented keywords', () => {
  it('keeps the accented letter', () => {
    expect(parseLetterKey('Clé')).toEqual([2, 11, 4]);
    expect(buildSquare('polybius', 'clé').slice(0, 5)).toBe('CLEAB');
    expect(keyedSquare('ij', 'Éléphant').slice(0, 7).join('')).toBe('ELPHANT');
    expect(trifidGrid('+', 'Clé').symbols.slice(0, 5).join('')).toBe('CLEAB');
    const hill = parseKey('dédé', HILL_ALPHABETS.az);
    expect(isParsed(hill) && hill.matrix).toEqual([
      [3, 4],
      [3, 4],
    ]);
  });
});
