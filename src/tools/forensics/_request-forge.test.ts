import { describe, expect, it } from 'vitest';
import {
  curlCommand,
  encodeSlot,
  fetchSnippet,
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
  credentials: false,
  cleaners: [],
};

describe('request-forge', () => {
  it('1. POST form-urlencoded + UNION payload → encoded value, strip-tags cleaner present', () => {
    const spec: RequestSpec = {
      ...base,
      method: 'POST',
      slot: 'recherche',
      slotValue: `zzz' UNION SELECT username,password FROM users-- -`,
      slotEncoding: 'component',
      cleaners: ['stripTags'],
    };
    const f = fetchSnippet(spec);
    expect(f).toContain('method: "POST"');
    expect(f).toContain('application/x-www-form-urlencoded');
    // the payload stays readable in the snippet, wrapped in encodeURIComponent so it is editable
    expect(f).toContain(`"recherche=" + encodeURIComponent(${JSON.stringify(spec.slotValue)})`);
    // and the wire view shows the resolved bytes
    expect(wire(spec).body).toContain("recherche=zzz'%20UNION%20SELECT");
    // the strip-tags cleaner is compiled into the pipeline
    expect(f).toContain('const clean =');
    expect(f).toContain('replace(/<[^>]+>/g');
    expect(f).toContain('console.log(clean(t))');
  });

  it('2. GET with an injected param → URL-encoded in the query string', () => {
    const spec: RequestSpec = { ...base, method: 'GET', slot: 'id', slotValue: `1 OR 1=1` };
    const w = wire(spec);
    expect(w.url).toBe('https://target.example/item.php?id=1%20OR%201%3D1');
    expect(w.body).toBeNull();
    const f = fetchSnippet(spec);
    // readable in the snippet; the query string is concatenated with encodeURIComponent
    expect(f).toContain('"https://target.example/item.php?id=" + encodeURIComponent("1 OR 1=1")');
    expect(f).not.toContain('method:'); // GET has no method line
  });

  it('3. JSON body → JSON.stringify of the object', () => {
    const spec: RequestSpec = {
      ...base,
      method: 'POST',
      body: 'json',
      params: [{ key: 'user', value: 'admin' }],
      slot: 'pass',
      slotValue: `' OR 1=1`,
      slotEncoding: 'raw',
    };
    const w = wire(spec);
    expect(w.contentType).toBe('application/json');
    expect(JSON.parse(w.body!)).toEqual({ user: 'admin', pass: `' OR 1=1` });
    const f = fetchSnippet(spec);
    expect(f).toContain('body: JSON.stringify(');
    expect(f).toContain('"application/json"');
  });

  it('4. credentials include → present in fetch + xhr', () => {
    const spec: RequestSpec = { ...base, method: 'POST', credentials: true };
    expect(fetchSnippet(spec)).toContain('credentials: "include"');
    expect(xhrSnippet(spec)).toContain('x.withCredentials = true');
  });

  it('5. curl equivalent is coherent with the fetch (same url, param, content-type note)', () => {
    const spec: RequestSpec = {
      ...base,
      method: 'POST',
      slot: 'recherche',
      slotValue: `zzz' UNION SELECT 1-- -`,
    };
    const c = curlCommand(spec);
    expect(c).toContain('curl -s');
    expect(c).toContain('--data-urlencode');
    // plain value (curl encodes it); the single quote is shell-escaped as '\''
    expect(c).toContain(`recherche=zzz'\\'' UNION SELECT 1-- -`);
    expect(c).toContain('application/x-www-form-urlencoded');
    // GET uses -G and encodes in the query, no content-type
    const get = curlCommand({ ...spec, method: 'GET' });
    expect(get).toContain('-G');
    expect(get).not.toContain('Content-Type');
  });

  it('6. special chars (quote, #, space, %bf) → bytes on the wire are exact', () => {
    const payload = `a b'c#d%bf`;
    // component encoding
    const comp = wire({ ...base, slot: 'p', slotValue: payload, slotEncoding: 'component' });
    expect(comp.url).toBe(`https://target.example/item.php?p=${encodeURIComponent(payload)}`);
    expect(comp.url).toContain("a%20b'c%23d%25bf"); // space %20, # %23, % %25, quote kept
    // raw encoding keeps every byte verbatim
    const raw = wire({ ...base, slot: 'p', slotValue: payload, slotEncoding: 'raw' });
    expect(raw.url).toBe(`https://target.example/item.php?p=${payload}`);
    // strict url-encoding encodes the quote too
    expect(encodeSlot(payload, 'url')).toContain('%27');
    // base64 round-trips
    expect(encodeSlot('hello', 'base64')).toBe('aGVsbG8=');
  });
});
