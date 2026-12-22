/**
 * Console request builder. 100% client-side and offline: it only *builds* a browser-console fetch
 * snippet, its curl equivalent and the exact bytes they would send, to paste against a target you
 * are allowed to test. Find The Flag never sends a request anywhere. The generic engine behind the
 * SQL-injection / XSS tools; for your own CTF or authorised work.
 */
import { bool, defineTool, select, text } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import {
  type BodyPreset,
  type Cleaner,
  curlCommand,
  fetchSnippet,
  type HttpMethod,
  isForbiddenHeader,
  isValidRegex,
  libEntry,
  type Param,
  PAYLOAD_LIBRARY,
  type RequestSpec,
  type SlotEncoding,
  wire,
  xhrSnippet,
} from './_request-forge';

const T = toolT('request-forge');

interface Opts {
  method: HttpMethod;
  url: string;
  params: string;
  slot: string;
  body: BodyPreset;
  payload: string;
  encoding: SlotEncoding;
  credentials: boolean;
  headers: string;
  stripTags: boolean;
  collapseWs: boolean;
  decodeEntities: boolean;
  jsonPretty: boolean;
  regex: string;
  xhr: boolean;
}

/** Parse "a=1 & b=2" (newline- or &-separated) into key/value pairs; blank lines dropped. */
function parsePairs(raw: string, splitter: RegExp): Param[] {
  return raw
    .split(splitter)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf('=');
      return i === -1
        ? { key: s, value: '' }
        : { key: s.slice(0, i).trim(), value: s.slice(i + 1) };
    });
}

/** Parse "Name: value" headers, separated by "|" (the option is a one-line box) or newlines. */
function parseHeaders(raw: string): Param[] {
  return raw
    .split(/\n|\|(?=\s*[\w-]+\s*:)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(':');
      return i === -1
        ? { key: s, value: '' }
        : { key: s.slice(0, i).trim(), value: s.slice(i + 1).trim() };
    });
}

function toSpec(input: string, o: Opts): RequestSpec {
  const lib = o.payload && o.payload !== 'free' ? libEntry(o.payload) : undefined;
  const slotValue = lib ? lib.value : input;
  const regex = o.regex.trim();
  if (regex && !isValidRegex(regex)) throw new ToolError(T('error.regex', { regex }));
  const cleaners: Cleaner[] = [];
  if (o.stripTags) cleaners.push('stripTags');
  if (o.decodeEntities) cleaners.push('decodeEntities');
  if (o.collapseWs) cleaners.push('collapseWs');
  if (o.jsonPretty) cleaners.push('jsonPretty');
  return {
    method: o.method,
    url: o.url.trim(),
    body: o.body,
    params: parsePairs(o.params, /[\n&]/),
    slot: o.slot.trim() || 'q',
    slotValue,
    slotEncoding: o.encoding,
    headers: parseHeaders(o.headers),
    credentials: o.credentials,
    cleaners,
    regex: regex || undefined,
  };
}

const authorisedNote = (): Output => ({ type: 'note', level: 'warn', text: T('note.authorised') });
const offlineNote = (): Output => ({ type: 'note', level: 'success', text: T('note.offline') });

export default defineTool({
  id: 'request-forge',
  name: 'Console request builder',
  category: 'forensics',
  description:
    'Build a browser-console fetch snippet and its curl equivalent for web exploitation, with method, headers, form/JSON/multipart bodies, a payload slot (library or free text), encodings, session cookies and response cleaners — and see the exact bytes sent. Builds strings only; it never sends a request.',
  tags: [
    'fetch',
    'curl',
    'console',
    'request',
    'http',
    'exploit',
    'payload',
    'xhr',
    'cookie',
    'session',
    'web',
    'csrf',
    'ssrf',
  ],
  input: 'text',
  live: true,
  // The payload can come from the library, and an empty one is still a request to build.
  runsEmpty: () => true,
  placeholder:
    "Free-text payload for the slot, e.g.  zzz' UNION SELECT username,password FROM users-- -",
  options: {
    method: select(
      'Method',
      [
        { value: 'GET', label: 'GET' },
        { value: 'POST', label: 'POST' },
        { value: 'PUT', label: 'PUT' },
        { value: 'PATCH', label: 'PATCH' },
        { value: 'DELETE', label: 'DELETE' },
      ],
      'POST',
    ),
    url: text('Target URL / endpoint', '', {
      placeholder: '?action=recherche  or  https://target.example/item.php',
      hint: 'Relative (runs same-origin from the page) or absolute. Your own target. Nothing is sent from here.',
    }),
    params: text('Other parameters', '', {
      placeholder: 'page=1 & sort=asc',
      hint: 'key=value, separated by &. Plain values: they are encoded for you.',
    }),
    slot: text('Payload slot (parameter name)', 'q', {
      hint: 'The parameter that carries the payload.',
    }),
    body: select(
      'Body',
      [
        { value: 'form', label: 'form-urlencoded' },
        { value: 'json', label: 'JSON' },
        { value: 'multipart', label: 'multipart' },
      ],
      'form',
      { segmented: true, showIf: (v) => v.method !== 'GET' },
    ),
    payload: select(
      'Payload',
      [
        { value: 'free', label: 'Free text (input box)' },
        ...PAYLOAD_LIBRARY.map((e) => ({ value: e.id, label: e.label })),
      ],
      'free',
    ),
    encoding: select(
      'Slot encoding',
      [
        { value: 'component', label: 'encodeURIComponent' },
        { value: 'url', label: 'URL-encode (strict)' },
        { value: 'raw', label: 'Raw (no encoding)' },
        { value: 'base64', label: 'base64' },
      ],
      'component',
    ),
    credentials: bool('Send session cookies (credentials: include)', true),
    headers: text('Extra headers', '', {
      placeholder: 'X-Requested-With: XMLHttpRequest',
      hint: 'Name: value, several separated by |',
    }),
    stripTags: bool('Clean: strip HTML tags', false),
    collapseWs: bool('Clean: collapse whitespace', false),
    decodeEntities: bool('Clean: decode HTML entities', false),
    jsonPretty: bool('Clean: pretty-print JSON', false),
    regex: text('Clean: extract by regex', '', {
      placeholder: 'flag\\{[^}]+\\}',
      hint: 'First match (capture group 1 if present) is logged instead of the body.',
    }),
    xhr: bool('Also show an XHR variant', false),
  },
  examples: [
    {
      label: 'POST form + UNION payload, strip tags',
      input: `zzz' UNION SELECT username,password FROM users-- -`,
      options: {
        method: 'POST',
        url: '?action=recherche',
        slot: 'recherche',
        body: 'form',
        stripTags: true,
      },
      expect: 'application/x-www-form-urlencoded',
    },
    {
      label: 'GET with an injected id',
      input: '1 OR 1=1',
      options: { method: 'GET', url: 'https://target.example/item.php', slot: 'id' },
      expect: 'id=1%20OR%201%3D1',
    },
    {
      label: 'JSON login body',
      input: `' OR 1=1`,
      options: {
        method: 'POST',
        url: '/api/login',
        body: 'json',
        params: 'user=admin',
        slot: 'pass',
        encoding: 'raw',
      },
      expect: 'JSON.stringify',
    },
    {
      label: 'Library payload: XSS <img onerror>',
      input: '',
      options: {
        method: 'GET',
        url: '/search',
        slot: 'q',
        payload: 'xss-img',
        encoding: 'component',
      },
      expect: 'encodeURIComponent("<img src=x onerror=alert(1)>")',
    },
    {
      label: 'Extract the flag by regex',
      input: `' OR 1=1-- `,
      options: { method: 'POST', url: '/login', slot: 'user', regex: 'flag\\{[^}]+\\}' },
      expect: '(no match)',
    },
  ],
  run(input, opts) {
    const o = opts as Opts;
    const spec = toSpec(input, o);
    const w = wire(spec);
    const lib = o.payload && o.payload !== 'free' ? libEntry(o.payload) : undefined;

    const out: Output[] = [authorisedNote()];

    if (lib) {
      out.push({ type: 'note', level: 'info', text: T('note.libPick', { label: lib.label }) });
      if (lib.deeper)
        out.push({ type: 'note', level: 'info', text: T('note.deeper', { tool: lib.deeper }) });
    }

    // The bytes actually on the wire — a mis-escape shows here instead of being debugged blind.
    const bytes: [string, string][] = [
      [T('kv.method'), spec.method],
      [T('kv.url'), w.url],
    ];
    if (w.body !== null) bytes.push([T('kv.body'), w.body]);
    if (w.multipart)
      bytes.push([T('kv.fields'), w.multipart.map((f) => `${f.key}=${f.value}`).join('\n')]);
    if (w.contentType) bytes.push([T('kv.contentType'), w.contentType]);
    out.push({ type: 'kv', label: T('label.bytes'), entries: bytes });
    if (w.cutAtHash) out.push({ type: 'note', level: 'warn', text: T('note.hashCut') });
    const refused = spec.headers.filter((h) => isForbiddenHeader(h.key)).map((h) => h.key);
    if (refused.length)
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.forbiddenHeaders', { headers: refused.join(', ') }),
      });

    out.push({ type: 'text', label: T('label.fetch'), value: fetchSnippet(spec) });
    out.push({ type: 'text', label: T('label.curl'), value: curlCommand(spec) });
    if (o.xhr) out.push({ type: 'text', label: T('label.xhr'), value: xhrSnippet(spec) });

    out.push({ type: 'note', level: 'info', text: T('note.whyConsole') });
    if (spec.method === 'GET' && o.body !== 'form') {
      out.push({ type: 'note', level: 'info', text: T('note.getNoBody') });
    }
    out.push(offlineNote());
    return out;
  },
});
