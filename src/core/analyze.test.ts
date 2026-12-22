import { describe, expect, it } from 'vitest';
import { latin1Encode, utf8Encode } from '../lib/bytes';
import { verdictOf } from '../ui/analysis-lessons';
import { analyze } from './analyze';

/** What the home page shows for a pasted text: the inputs come from a corpus made with Python. */
const flagsOf = async (text: string) =>
  (await analyze(utf8Encode(text))).findings
    .filter((f) => f.flag)
    .map((f) => `${f.confidence} ${f.flag}`);

describe('analyze: what is announced as a flag', () => {
  it('never announces a flag in ordinary source code', async () => {
    for (const code of [
      'body{margin:0;font:16px/1.5 sans-serif}a{color:#06c}.nav{display:flex}',
      'p := point{1,2}\nfmt.Println(p, map[string]int{"a":1})\n',
      '<style>h1{color:red}</style><h1>Welcome</h1>',
      'Use f{x} or set{1,2,3}.',
    ]) {
      expect(await flagsOf(code), code).toEqual([]);
    }
  });

  it('does not call a still-encrypted flag confirmed', async () => {
    // flag{shift_by_eleven} shifted by 11, and flag{rot13_is_not_encryption} under ROT13.
    expect(await flagsOf('qwlr{dstqe_mj_pwpgpy}')).toEqual(['probable qwlr{dstqe_mj_pwpgpy}']);
    const rot = await analyze(utf8Encode('synt{ebg13_vf_abg_rapelcgvba}'));
    expect(rot.findings[0]).toMatchObject({
      confidence: 'confirmed',
      flag: 'flag{rot13_is_not_encryption}',
    });
  });

  it('keeps accents in a decoded flag', async () => {
    // base64.b64encode('flag{caf\u00e9_cr\u00e8me}'.encode())
    expect(await flagsOf('ZmxhZ3tjYWbDqV9jcsOobWV9')).toEqual([
      'confirmed flag{caf\u00e9_cr\u00e8me}',
    ]);
  });

  it('needs a readable body in binary data', async () => {
    const noise = latin1Encode('\0\x01\x92\xfekey{\x8f\xc3(\x02}\xff\xfe\0\x07 ctf{real_one} \xe2');
    const r = await analyze(noise);
    expect(r.findings.filter((f) => f.flag).map((f) => f.flag)).toEqual(['ctf{real_one}']);
  });

  it('says a decoded flag is a flag, not a hidden file', async () => {
    // Found by the text chain, whose finding is of kind "decoded".
    const r = await analyze(utf8Encode('synt{ebg13_vf_abg_rapelcgvba}'));
    expect(verdictOf(r)).toEqual({
      key: 'ui.analysis.verdict.flag',
      params: { flag: 'flag{rot13_is_not_encryption}' },
    });
  });
});

describe('analyze: encoded tokens and ordinary texts', () => {
  it('decodes a token inside JSON, a page, a JWT or a command line', async () => {
    // base64.b64encode(b'flag{json_field}'), and the same of UTF-16LE for powershell -enc.
    const b64 = 'ZmxhZ3tqc29uX2ZpZWxkfQ==';
    expect(await flagsOf(`{"user": "bob", "id": 42, "data": "${b64}"}`)).toEqual([
      'confirmed flag{json_field}',
    ]);
    expect(await flagsOf(`<p>Hi</p><!-- TODO: ${b64} -->`)).toEqual(['confirmed flag{json_field}']);
    // {"alg":"none"}.{"note":"flag{claim_1}"}
    expect(await flagsOf('eyJhbGciOiJub25lIn0.eyJub3RlIjoiZmxhZ3tjbGFpbV8xfSJ9.')).toEqual([
      'confirmed flag{claim_1}',
    ]);
    expect(
      await flagsOf(
        'powershell -nop -enc ZQBjAGgAbwAgACIAZgBsAGEAZwB7AHAAdwBzAGgAXwAxADYAfQAiAA==',
      ),
    ).toEqual(['confirmed flag{pwsh_16}']);
  });

  it('reads a UTF-16 text file', async () => {
    // Python: 'flag{wide}'.encode('utf-16') (little endian, with its byte order mark).
    const file = Uint8Array.from([
      0xff,
      0xfe,
      ...[...'flag{wide}'].flatMap((c) => [c.charCodeAt(0), 0]),
    ]);
    expect((await analyze(file)).findings[0]).toMatchObject({ flag: 'flag{wide}' });
  });

  it('claims nothing about prose, foreign languages, SQL or a hexdump', async () => {
    for (const text of [
      'Старый дом стоял на краю деревни, и никто не помнил, кто его построил. Зимой в трубе выл ветер, а весной под крышей селились ласточки.',
      'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.',
      'SELECT u.id, u.name, COUNT(o.id) AS n FROM users u LEFT JOIN orders o ON o.user_id = u.id WHERE u.active = 1 GROUP BY u.id ORDER BY n DESC LIMIT 10;',
      '00000000: 7f45 4c46 0201 0100 0000 0000 0000 0000  .ELF............\n00000010: 636f 6e66 6967 3d66 6f6f 5f62 6172 5f62  config=foo_bar_b\n00000020: 617a 0001 02                             az...\n',
    ]) {
      const { findings } = await analyze(utf8Encode(text));
      expect(
        findings.filter((f) => f.confidence !== 'candidate'),
        text.slice(0, 20),
      ).toEqual([]);
    }
  });

  it('still names the cipher of a transposed text', async () => {
    // Four-rail fence of an English sentence, made with a separate Python implementation.
    const text =
      'WEUTOOPMEANEESEINWETRVUYIEATPNAEMGLSTRHSATTDENEHHHORHSTUELEEIBHTRLADTATRIBHRADTOYOBLEHOMAOBTRNTTLDNMFHISTECMMIEONTILRFDHOOTEPTWRDHTELEDROEHTEETABLGWNTHDERLETOEOEWOLTTHRTHSTABDUDIVETHDIEEEIHCLTEEOEHTAVREONHRIHVAEONEOPNLMILMNEERODNATOTALNRIETKCDWNREOOEHOLESACVGAHSSHEHTNEGUDEALALFUSNB';
    const { findings } = await analyze(utf8Encode(text));
    expect(findings).toContainEqual(
      expect.objectContaining({ kind: 'cipher-hint', title: 'transposition' }),
    );
  });
});
