import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  curlCommand,
  fetchSnippet,
  isValidRegex,
  type RequestSpec,
  wire,
  xhrSnippet,
} from './_request-forge';

const base: RequestSpec = {
  method: 'GET',
  url: 'https://target.example/item.php',
  body: 'form',
  params: [],
  slot: 'q',
  slotValue: 'x',
  slotEncoding: 'component',
  headers: [],
  credentials: true,
  cleaners: [],
};
const UNION = `zzz' UNION SELECT username,password FROM users-- -`;

describe('request-forge snippets', () => {
  it('keeps the payload readable in the fetch, with the cleaners in the pipeline', () => {
    const f = fetchSnippet({
      ...base,
      method: 'POST',
      url: '?action=recherche',
      slot: 'recherche',
      slotValue: UNION,
      cleaners: ['stripTags'],
    });
    expect(f).toContain('fetch("?action=recherche"');
    expect(f).toContain(`body: "recherche=" + encodeURIComponent("${UNION}")`);
    expect(f).toContain('"Content-Type": "application/x-www-form-urlencoded"');
    expect(f).toContain('t.replace(/<[^>]+>/g, " ")');
  });

  it('credentials: include when asked, omit otherwise (the default would still send cookies)', () => {
    expect(fetchSnippet(base)).toContain('credentials: "include"');
    expect(xhrSnippet(base)).toContain('x.withCredentials = true');
    expect(fetchSnippet({ ...base, credentials: false })).toContain('credentials: "omit"');
  });

  it('gives curl an absolute URL and keeps a relative one relative for the browser', () => {
    const spec: RequestSpec = { ...base, method: 'POST', url: '?action=x' };
    expect(curlCommand(spec)).toContain("'https://target.example/?action=x'");
    expect(wire(spec).url).toBe('?action=x');
    expect(wire({ ...base, url: '/s?a=1' }).url).toBe('/s?a=1&q=x');
    expect(wire({ ...base, url: '/s?' }).url).toBe('/s?q=x');
    expect(wire({ ...base, url: '/s#top' }).url).toBe('/s?q=x');
  });

  it('leaves out of the fetch the headers a browser refuses, and keeps them for curl', () => {
    const spec = { ...base, headers: [{ key: 'Referer', value: 'https://admin.example/' }] };
    expect(fetchSnippet(spec)).not.toContain('Referer');
    expect(xhrSnippet(spec)).not.toContain('Referer');
    expect(curlCommand(spec)).toContain("-H 'Referer: https://admin.example/'");
  });

  it('a Content-Type given by the user replaces the preset', () => {
    const spec: RequestSpec = {
      ...base,
      method: 'POST',
      headers: [{ key: 'content-type', value: 'text/xml' }],
    };
    expect(fetchSnippet(spec)).not.toContain('form-urlencoded');
    expect(curlCommand(spec)).not.toContain('form-urlencoded');
  });

  it('says that a raw # cuts the payload of a GET', () => {
    const w = wire({ ...base, slotEncoding: 'raw', slotValue: `admin'#` });
    expect(w.url).toBe('https://target.example/item.php?q=admin%27');
    expect(w.cutAtHash).toBe(true);
  });

  it('knows a broken regex before writing it in a snippet', () => {
    expect(isValidRegex('flag\\{[^}]+\\}')).toBe(true);
    expect(isValidRegex('flag(')).toBe(false);
  });
});

/**
 * The oracle: run the generated fetch and curl for real against a local server and compare what it
 * receives with what the tool says is sent. String assertions alone let through a raw %bf sent as
 * %25bf by curl, a "+" of a base64 value read as a space, and a curl -F that opened "<img" as a file.
 */
describe('request-forge against a real server', () => {
  interface Got {
    method: string;
    url: string;
    type: string;
    body: string;
  }
  let server: Server;
  let origin = '';
  let got: Got[] = [];
  let reply = 'ok';

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d: Buffer) => chunks.push(d));
      req.on('end', () => {
        got.push({
          method: req.method ?? '',
          url: req.url ?? '',
          type: req.headers['content-type'] ?? '',
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.end(reply);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  /** Runs the snippet as the console does, and returns what it logged. */
  async function runFetch(spec: RequestSpec): Promise<{ got: Got; logged: unknown[] }> {
    got = [];
    const logged: unknown[] = [];
    let done: Promise<unknown> = Promise.resolve();
    const spy = (url: string, init: RequestInit) => {
      const res = fetch(url, init);
      done = res;
      return res;
    };
    new Function('fetch', 'console', fetchSnippet(spec))(spy, {
      log: (...a: unknown[]) => logged.push(...a),
    });
    await done;
    await expect.poll(() => logged.length).toBeGreaterThan(0);
    return { got: got[0]!, logged };
  }

  async function runCurl(spec: RequestSpec): Promise<Got> {
    got = [];
    await new Promise<void>((resolve, reject) =>
      execFile('sh', ['-c', curlCommand(spec)], { env: { PATH: process.env.PATH } }, (e) =>
        e ? reject(e) : resolve(),
      ),
    );
    return got[0]!;
  }

  const PAYLOADS = [
    `a b'c#d+%bf`,
    `%bf%27 OR 1=1-- -`,
    '<img src=x onerror=alert(1)>',
    '@/etc/x',
    'é€ >>>???',
  ];
  const fields = (s: string) => [...new URLSearchParams(s)];
  const queryOf = (url: string) => new URL(url, origin).search.slice(1);

  for (const method of ['GET', 'POST', 'PUT'] as const)
    for (const slotEncoding of ['component', 'url', 'raw', 'base64'] as const)
      it(`${method} form, ${slotEncoding}: shown = sent by fetch = sent by curl`, async () => {
        for (const slotValue of PAYLOADS) {
          const spec: RequestSpec = {
            ...base,
            url: `${origin}/x?k=1`,
            method,
            slotEncoding,
            slotValue,
            params: [{ key: 'a&b', value: 'c d&e' }],
          };
          const shown = wire(spec);
          const f = (await runFetch(spec)).got;
          const c = await runCurl(spec);
          expect(f.method).toBe(method);
          expect(origin + f.url).toBe(shown.url);
          expect(f.body).toBe(shown.body ?? '');
          expect(c.method).toBe(method);
          // --data-urlencode writes a space as "+": compare the fields a server reads.
          const text = (g: Got) => (method === 'GET' ? queryOf(g.url) : g.body);
          expect(fields(text(c))).toEqual(fields(text(f)));
          if (method !== 'GET') expect(c.type).toBe('application/x-www-form-urlencoded');
        }
      });

  it('an encoded payload arrives intact, whatever its characters', async () => {
    for (const slotValue of PAYLOADS) {
      const spec: RequestSpec = { ...base, url: `${origin}/x`, method: 'POST', slotValue };
      expect(fields((await runFetch(spec)).got.body)).toEqual([['q', slotValue]]);
      const b64 = fields((await runFetch({ ...spec, slotEncoding: 'base64' })).got.body)[0]![1];
      expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(slotValue);
    }
  });

  it('a raw %bf reaches the server as the byte BF, also with curl', async () => {
    const spec: RequestSpec = {
      ...base,
      url: `${origin}/x`,
      method: 'POST',
      slotEncoding: 'raw',
      slotValue: '%bf%27',
    };
    expect((await runCurl(spec)).body).toBe('q=%bf%27');
  });

  it('JSON and multipart carry the plain payload with the default encoding', async () => {
    for (const slotValue of PAYLOADS) {
      const spec: RequestSpec = {
        ...base,
        url: `${origin}/x`,
        method: 'POST',
        slotValue,
        params: [{ key: 'user', value: '@admin' }],
      };
      for (const g of [
        (await runFetch({ ...spec, body: 'json' })).got,
        await runCurl({ ...spec, body: 'json' }),
      ]) {
        expect(g.type).toBe('application/json');
        expect(JSON.parse(g.body)).toEqual({ user: '@admin', q: slotValue });
      }
      for (const g of [
        (await runFetch({ ...spec, body: 'multipart' })).got,
        await runCurl({ ...spec, body: 'multipart' }),
      ]) {
        const form = await new Response(g.body, { headers: { 'content-type': g.type } }).formData();
        expect([...form]).toEqual([
          ['user', '@admin'],
          ['q', slotValue],
        ]);
      }
    }
  });

  it('cleans and extracts from the response', async () => {
    const spec: RequestSpec = { ...base, url: `${origin}/x` };
    reply = `<b>a&nbsp;b</b>\n&amp;lt; &#39;&#x27; ${'.'.repeat(3000)} path/flag{late}`;
    const plain = (await runFetch(spec)).logged;
    expect(plain).toEqual([reply]); // whole, not the first 2000 characters
    const cleaned = await runFetch({
      ...spec,
      cleaners: ['stripTags', 'decodeEntities', 'collapseWs'],
    });
    expect(cleaned.logged[0]).toMatch(/^a b &lt; '' \.{3000}/);
    for (const regex of ['path/(flag\\{[^}]+\\})', 'path\\/(flag\\{[^}]+\\})'])
      expect((await runFetch({ ...spec, regex })).logged).toEqual(['flag{late}']);
    reply = '{"a":[1]}';
    expect((await runFetch({ ...spec, cleaners: ['jsonPretty'] })).logged).toEqual([
      '{\n  "a": [\n    1\n  ]\n}',
    ]);
    reply = 'ok';
  });

  it('every snippet can be pasted twice in the same console', () => {
    for (const body of ['form', 'json', 'multipart'] as const) {
      const spec: RequestSpec = { ...base, method: 'POST', body, cleaners: ['stripTags'] };
      for (const code of [
        fetchSnippet(spec),
        xhrSnippet({ ...spec, regex: 'a' }),
        xhrSnippet(spec),
      ])
        expect(() => new Function(`${code}\n${code}`)).not.toThrow();
    }
  });
});
