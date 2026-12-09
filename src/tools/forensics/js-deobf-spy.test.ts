import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resultToText } from '../../core/result-text';
import type { Output } from '../../core/types';
import { findCrypto } from './_js-deobf-crypto';
import type { HookCall } from './_js-deobf-hooks';
import { looksLikeHtml, readPage } from './_js-deobf-page';
import { runInNodeVm, type SandboxHookOptions } from './_js-deobf-run';
import { instrumentSpies, parseSpyNames } from './_js-deobf-spy';
import tool from './js-deobfuscate';

const run = (code: string, hook: SandboxHookOptions = {}) =>
  runInNodeVm(code, { timeoutMs: 2000, hook });
const spied = (code: string, names: string, mode: 'log' | 'capture' = 'log') =>
  run(instrumentSpies(code, parseSpyNames(names)).code, { spyMode: mode });
const dialogs = (events: { kind: string; detail: string }[]) =>
  events.filter((e) => e.kind === 'dialog').map((e) => e.detail);

describe('instrumentSpies', () => {
  it('wraps declarations, assigned and named expressions, and methods', () => {
    const src = [
      'function a(x) { return x; }',
      'var b = function (y) { return y; };',
      'var c = function inner(z) { return z; };',
      'var o = { d: function () { return 1; } };',
      'o.e = function () {};',
    ].join('\n');
    const r = instrumentSpies(src, ['a', 'b', 'inner', 'd', 'e']);
    expect(r.sites.map((s) => s.name)).toEqual(['a', 'b', 'inner', 'd', 'e']);
    expect(r.missing).toEqual([]);
    expect(r.code).toContain('return __ftf_spy__("a", this, arguments, function (x) {');
  });

  it('never touches a name in a string or a comment, nor async / generator functions', () => {
    const src = `var s = "function a(x) {}"; // function a(y) {}\nasync function a() {}\nfunction* a() {}`;
    const r = instrumentSpies(src, ['a']);
    expect(r.code).toBe(src);
    expect(r.missing).toEqual(['a']);
  });

  it('* spies every named function; names are parsed from a list', () => {
    expect(parseSpyNames('Ox5f8, decrypt;bad-name *')).toEqual(['Ox5f8', 'decrypt', '*']);
    const r = instrumentSpies('function a(){} var b = function(){};', ['*']);
    expect(r.sites.map((s) => s.name)).toEqual(['a', 'b']);
  });
});

describe('spied run', () => {
  it('log mode: arguments and result recorded, behaviour unchanged (this, arguments, closures)', async () => {
    const res = await spied(
      `var base = 40;
       function add(a, b) { return base + a + b + arguments.length + (this && this.k ? this.k : 0); }
       var o = { k: 100, m: add };
       alert(add(1, 1) + ' ' + o.m(0, 0));`,
      'add',
    );
    expect(dialogs(res.events)).toEqual(['44 142']);
    expect(res.calls.map((c) => [c.name, c.args, c.ret, c.skipped])).toEqual([
      ['add', ['1', '1'], '44', false],
      ['add', ['0', '0'], '142', false],
    ]);
  });

  it('capture mode: the arguments are recorded and the body is NOT run', async () => {
    const res = await spied(
      `function Ox5f8(k, c) { alert("ran"); return "x"; }
       var key = ["a", "b", "c"].join("") + (6 * 7);
       alert(String(Ox5f8(key, "blob")));`,
      'Ox5f8',
      'capture',
    );
    expect(dialogs(res.events)).toEqual(['undefined']);
    expect(res.calls).toEqual([
      { name: 'Ox5f8', args: ['abc42', 'blob'], ret: '', error: '', skipped: true },
    ]);
  });

  it('a throw inside a spied function is recorded and thrown on', async () => {
    const res = await spied('function f() { throw new Error("boom"); } f();', 'f');
    expect(res.calls[0]!.error).toContain('boom');
    expect(res.scriptError).toContain('boom');
  });
});

describe('watched built-ins', () => {
  it('JSON.parse and btoa are recorded', async () => {
    // A bare V8 context has no btoa (the browser test, e2e/js-deobfuscate.spec.ts, covers it).
    const res = await run(`JSON.parse('{"k":1}');`);
    expect(res.calls.map((c) => [c.name, c.args[0], c.ret])).toEqual([
      ['JSON.parse', '{"k":1}', '{"k":1}'],
    ]);
  });

  it('CryptoJS stand-in (library not pasted): the call is recorded, not run', async () => {
    const res = await run(
      `var out = CryptoJS.AES.decrypt("U2FsdGVkX1+blob", "pass" + 1).toString(CryptoJS.enc.Utf8); alert(out);`,
      { cryptoShim: true },
    );
    expect(res.calls).toEqual([
      {
        name: 'CryptoJS.AES.decrypt',
        args: ['U2FsdGVkX1+blob', 'pass1'],
        ret: '',
        error: '',
        skipped: true,
      },
    ]);
    expect(dialogs(res.events)[0]).toContain('decrypted outside the sandbox');
  });

  it('a CryptoJS the script brings is watched, not replaced: its result is recorded', async () => {
    // A homemade stand-in with the library's shape (var CryptoJS = CryptoJS || …).
    const lib = `var CryptoJS = CryptoJS || (function () {
      var C = {};
      C.enc = { Utf8: { name: "utf8" } };
      C.AES = { decrypt: function (c, k) {
        return { words: [0x46544621], sigBytes: 4, toString: function (e) { return e && e.name === "utf8" ? "FTF!" : "46544621"; } };
      } };
      return C;
    })();`;
    const res = await run(
      `${lib}\nalert(CryptoJS.AES.decrypt("ct", "k").toString(CryptoJS.enc.Utf8));`,
      {
        cryptoShim: false,
      },
    );
    expect(dialogs(res.events)).toEqual(['FTF!']);
    expect(res.calls.map((c) => [c.name, c.args, c.ret])).toEqual([
      ['CryptoJS.AES.decrypt', ['ct', 'k'], 'FTF!'],
    ]);
  });

  it('the page stand-in answers location, document.domain, title and body', async () => {
    const res = await run(
      `alert([location.hostname, document.domain, location.protocol, document.title, document.body.textContent].join("|"));`,
      {
        page: {
          url: 'https://Vault.CTF.example:8443/a/b?x=1#h',
          title: 'Session 2026',
          html: '<p>© 2026</p>',
          text: '© 2026',
        },
      },
    );
    expect(dialogs(res.events)).toEqual([
      'vault.ctf.example|vault.ctf.example|https:|Session 2026|© 2026',
    ]);
  });
});

describe('readPage', () => {
  const html = `<!doctype html><html><head><title>T &amp; 1</title>
<script src="https://cdn.example/lib.js"></script>
<script type="application/json">{"not":"code"}</script></head>
<body><p>Hello</p><script>var a = 1;</script><script>alert(a);</script></body></html>`;
  it('takes the inline scripts in order, lists the external ones, keeps the page', () => {
    expect(looksLikeHtml(html)).toBe(true);
    expect(looksLikeHtml('var a = "<script>";')).toBe(false);
    const p = readPage(html);
    expect(p.code).toBe('var a = 1;\n;\nalert(a);');
    expect(p.inline).toBe(2);
    expect(p.external).toEqual(['https://cdn.example/lib.js']);
    expect(p.title).toBe('T & 1');
    expect(p.text).toBe('T & 1 Hello');
    expect(p.html).not.toContain('<script');
  });
});

describe('readPage on hostile markup', () => {
  it('thousands of unclosed <style and <!-- stay linear', () => {
    const page = '<html><title>x</title><script>1</script>' + '<style<!--'.repeat(100_000);
    const t0 = Date.now();
    const p = readPage(page);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(p.code).toBe('1');
    expect(p.title).toBe('x');
  });
});

describe('findCrypto', () => {
  // printf 'FTF{double_b64_salted}' | openssl enc -aes-256-cbc -md md5 -a -A -pass pass:'example.org1337-2026'
  const BLOB = 'U2FsdGVkX18rCptgwG1P+uLL9/6RJIkh2ziLpVq7NcqZ7conxnIiXKhSf7iDsRzf';
  const call = (name: string, args: string[], ret = ''): HookCall => ({
    name,
    args,
    ret,
    error: '',
    skipped: true,
  });
  it('pairs a captured blob with the passphrase among the same call’s arguments', async () => {
    const r = await findCrypto([call('dec', ['example.org1337-2026', BLOB])]);
    expect(r.found).toHaveLength(1);
    expect(r.found[0]!.result.text).toBe('FTF{double_b64_salted}');
    expect(r.unsolved).toEqual([]);
  });
  it('uses what a spied key builder returned', async () => {
    const r = await findCrypto([
      call('makeKey', [], 'example.org1337-2026'),
      call('dec', [BLOB, 'wrong']),
    ]);
    expect(r.found[0]!.passphrase).toBe('example.org1337-2026');
  });
  it('a blob without its passphrase is reported as unsolved, never as a result', async () => {
    const r = await findCrypto([call('dec', [BLOB, 'nope'])]);
    expect(r.found).toEqual([]);
    expect(r.unsolved.map((u) => u.blob)).toEqual([BLOB]);
  });
});

describe('the tool on the homemade CTF page', () => {
  const html = readFileSync(
    new URL('../../../public/samples/js-deobf-cryptojs.html', import.meta.url),
    'utf8',
  );
  type Opts = Parameters<typeof tool.run>[1];
  const base: Opts = {
    mode: 'sandbox',
    timeout: '1000',
    beautify: true,
    spy: '',
    spyMode: 'log',
    pageUrl: 'https://vault.ctf.example/',
  };
  const textOf = (out: Output[], label: string) =>
    out.flatMap((o) => (o.type === 'text' && o.label === label ? [o.value] : []))[0] ?? '';

  it('catches the run-time key in CryptoJS and decrypts; the writeup shows how', async () => {
    const out = await tool.run(html, base);
    expect(textOf(out, 'Plaintext')).toBe('FTF{spied_key_double_b64}');
    const md = textOf(out, 'How it was found (Markdown writeup)');
    expect(md).toContain('vault.ctf.example13412026');
    expect(md).toContain('openssl enc -d -aes-256-cbc -a -A -md md5');
    expect(md).toContain('atob was called 1 time(s)');
    expect(resultToText(out)).toContain('https://cdn.example/crypto-js/4.2.0/crypto-js.min.js');
  });

  it('spying Ox5f8 in capture mode gets the key and the double-base64 blob, peeled twice', async () => {
    const out = await tool.run(html, { ...base, spy: 'Ox5f8', spyMode: 'capture' });
    expect(textOf(out, 'Plaintext')).toBe('FTF{spied_key_double_b64}');
    expect(resultToText(out)).toContain('base64 layers peeled: 2');
    expect(textOf(out, 'The same by hand (OpenSSL)')).toContain('| base64 -d | openssl enc -d');
  });

  it('without the page address the key is wrong: nothing decrypted, and it says so', async () => {
    const out = await tool.run(html, { ...base, pageUrl: '' });
    expect(textOf(out, 'Plaintext')).toBe('');
    expect(resultToText(out)).toContain('none of the captured values is its passphrase');
  });
});

describe('the sandbox frame page', () => {
  const page = readFileSync(new URL('../../../public/js-sandbox.html', import.meta.url), 'utf8');
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)![1]!;
  it('allows its own inline script by hash only, and no network destination', () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!;
    const hash = createHash('sha256').update(script).digest('base64');
    expect(csp).toContain(`'sha256-${hash}'`);
    expect(csp).toMatch(/^default-src 'none';/);
    expect(csp).not.toMatch(/connect-src|'self'|https?:|unsafe-inline|\*/);
    expect(csp).toContain('worker-src blob:');
  });
});
