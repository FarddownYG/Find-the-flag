import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import tool from './shadow-crack';

const NO = { crack: false, wordlist: null };
const run = async (text: string, opts: { crack: boolean; wordlist: null } = NO) =>
  resultToText(await tool.run(text, opts));

describe('shadow-crack tool', () => {
  it('identifies schemes and exports the right hashcat modes', async () => {
    const text = [
      'alice:$1$abcdefgh$oQKjMDh9kFWcB1h8Ce/kG1',
      'bob:$5$ctfsalt2$SQXQP/itz70Zy/TOoVozrYBMlkuENNR97kZqbuI5Cj4',
      'carol:$6$ctfsalt1$FuvSfnSunnEm80ENVrHR0xw6vqjkgtAkZnKNqelA4saT1H3C.yADZ9bI/GKcgXe1VOdfHlnqcQL1wmc4cZouq/',
      'svc:$2b$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW',
    ].join('\n');
    const r = await run(text);
    expect(r).toContain('md5crypt');
    expect(r).toContain('hashcat -m 7400'); // sha256crypt
    expect(r).toContain('hashcat -m 1800'); // sha512crypt
    expect(r).toContain('hashcat -m 3200'); // bcrypt (export only)
  });

  it('cracks a weak sha256crypt password and recomputes the hash to confirm', async () => {
    const text = 'bob:$5$ctfsalt2$SQXQP/itz70Zy/TOoVozrYBMlkuENNR97kZqbuI5Cj4';
    const r = await run(text, { crack: true, wordlist: null });
    expect(r).toContain('Welcome1!');
  });

  it('rejects input with no crypt hash', async () => {
    await expect(tool.run('nothing here', NO)).rejects.toThrow();
  });
});
