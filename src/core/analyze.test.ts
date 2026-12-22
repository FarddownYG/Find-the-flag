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
