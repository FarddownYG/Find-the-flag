import { defineTool, bool, toggle } from '../../core/define';
import { toolT } from '../../i18n/tool-text';
import { fromBase64, isValidUtf8, toBase64 } from '../../lib/bytes';

const T = toolT('base64');

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export default defineTool({
  id: 'base64',
  name: 'Base64',
  category: 'encoding',
  description: 'Encode or decode Base64 (standard and URL-safe, padding optional).',
  tags: ['b64', 'atob', 'btoa', 'base-64'],
  input: 'bytes',
  placeholder: 'ZmxhZ3tiYXNlNjRfaXNfbm90X2NyeXB0b30=',
  live: true,
  options: {
    mode: toggle('Mode', ['decode', 'encode']),
    alphabet: toggle('Alphabet', [
      { value: 'std', label: 'Standard +/' },
      { value: 'url', label: 'URL-safe -_' },
    ]),
    pad: bool('Pad with =', true, { showIf: (v) => v.mode === 'encode' }),
  },
  examples: [
    {
      label: 'Decode a flag',
      input: 'ZmxhZ3tiYXNlNjRfaXNfbm90X2NyeXB0b30=',
      expect: 'flag{base64_is_not_crypto}',
    },
    {
      label: 'Encode text',
      input: 'hello CTF',
      options: { mode: 'encode' },
      expect: 'aGVsbG8gQ1RG',
    },
  ],
  detect({ text }) {
    const t = text?.trim() ?? '';
    if (t.length < 8 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t.replace(/\s+/g, ''))) return null;
    // Digits only (char codes in decimal or octal, 0/1 binary, a big number) are not Base64,
    // nor are "20-8-5" letter numbers or a UUID.
    if (/^[\d\s-]+$/.test(t) || /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(t)) return null;
    // Wrapped Base64 has lines of one length, the last one shorter: anything else with spaces
    // in it is words.
    const lines = t.split(/\s+/);
    const width = lines[0]!.length;
    if (lines.length > 1) {
      const last = lines[lines.length - 1]!.length;
      if (width < 8 || last > width || lines.slice(0, -1).some((l) => l.length !== width))
        return null;
    }
    const body = lines.join('');
    const len = body.length;
    if (body.replace(/=+$/, '').length % 4 === 1) return null; // no Base64 has this length
    // One-case hexadecimal or letters: possible, but hex, a hash or a cipher is likelier.
    const oneCase = /^(?:[\da-f]+|[\dA-F]+|[A-Z]+|[a-z]+)$/.test(body);
    const score = oneCase ? 0.3 : len % 4 === 0 || !t.includes('=') ? 0.8 : 0.5;
    return { score, options: { mode: 'decode' }, reason: T('detect.charset') };
  },
  run({ bytes }, { mode, alphabet, pad }) {
    const abc = alphabet === 'url' ? URL_SAFE : STD;
    if (mode === 'encode') return [{ type: 'text', value: toBase64(bytes, abc, pad) }];
    // A "data:image/png;base64,…" URI copied from a page: only what follows the comma is Base64.
    const text = new TextDecoder().decode(bytes).replace(/^\s*data:[^,\n]*;base64,/i, '');
    const out = fromBase64(text, abc);
    // 4n + 1 characters: the last one holds only 6 bits, so it gave no byte.
    const cut = text.replace(/\s+/g, '').replace(/=+$/, '').length % 4 === 1;
    return [
      { type: 'bytes', value: out, filename: 'decoded.bin' },
      ...(cut ? [{ type: 'note' as const, level: 'warn' as const, text: T('note.cut') }] : []),
      ...(isValidUtf8(out)
        ? []
        : [
            {
              type: 'note' as const,
              level: 'info' as const,
              text: T('note.binary'),
            },
          ]),
    ];
  },
});
