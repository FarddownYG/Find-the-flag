import { describe, expect, it } from 'vitest';
import { concatBytes, latin1Encode } from '../../lib/bytes';
import { classifyStream, findStreamFlag } from './_lsb-classify';

/** Unprintable filler, so that only the text under test can look like something. */
const noise = (n: number) => Uint8Array.from({ length: n }, (_, i) => 128 + ((i * 37) % 128));
const at = (before: number, text: string) =>
  concatBytes(noise(before), latin1Encode(text), noise(50));

describe('flags in a stream of low bits', () => {
  it.each(['oaPlH8{Uz=^}', 'dJg-{!d`u}', 'H3U{dRg@Oa}'])(
    'does not take the random match %s for a flag',
    (junk) => {
      // The three matches numpy's PCG64 (seed 1) gives over 400 simulated scans of pure noise.
      expect(findStreamFlag(at(3000, junk))).toBeNull();
      expect(classifyStream(at(3000, junk))?.kind).not.toBe('flag');
    },
  );

  it('still finds a real flag after such a match', () => {
    const b = concatBytes(at(3000, 'H3U{dRg@Oa}'), latin1Encode('picoCTF{ab12}'));
    expect(findStreamFlag(b)?.flag).toBe('picoCTF{ab12}');
  });

  it('keeps short flags with a known prefix, at the start, or with a longer body', () => {
    expect(findStreamFlag(at(3000, 'FTF{lsb1}'))?.flag).toBe('FTF{lsb1}');
    expect(findStreamFlag(at(4, 'ABC{x_y1}'))?.flag).toBe('ABC{x_y1}');
    expect(findStreamFlag(at(3000, 'ABC{hidden_here}'))).toEqual({
      at: 3000,
      flag: 'ABC{hidden_here}',
    });
  });
});
