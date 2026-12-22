import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import tool from './ntlm-crack';

const NO = { crack: false, wordlist: null };
const run = async (text: string, opts: { crack: boolean; wordlist: null } = NO) =>
  resultToText(await tool.run(text, opts));

describe('ntlm-crack tool', () => {
  it('cracks NT=MD4(UTF-16LE("password")) from a pwdump line and flags the empty LM', async () => {
    const text =
      'Administrator:500:aad3b435b51404eeaad3b435b51404ee:8846f7eaee8fb117ad06bdd830b7586c:::';
    const r = await run(text, { crack: true, wordlist: null });
    expect(r).toContain('password');
    expect(r).toContain('hashcat -m 1000');
  });

  it('identifies a stored LM hash and exports mode 3000', async () => {
    // LM/NT of "WELCOME" (uppercased for LM): export-only path.
    const text = 'user:1001:898f30164a203ddfaad3b435b51404ee:2e4dbf83aa056289935aa9ff1ee2a217:::';
    const r = await run(text);
    expect(r).toContain('hashcat -m 1000');
    expect(r).toContain('hashcat -m 3000');
    expect(r).toContain('lm.txt Every non-empty LM hash');
  });

  it('reads a dump that prints NO PASSWORD for the LM hash', async () => {
    const text = 'bob:1001:NO PASSWORD*********************:8846f7eaee8fb117ad06bdd830b7586c:::';
    expect(await run(text, { crack: true, wordlist: null })).toContain('Password: password');
  });

  it('accepts a bare NT hash and exports the command', async () => {
    const r = await run('b4b9b02e6f09a9bd760f388b67351e2b');
    expect(r).toContain('hashcat -m 1000');
  });

  it('rejects input with no hash', async () => {
    await expect(tool.run('nothing here', NO)).rejects.toThrow();
  });
});
