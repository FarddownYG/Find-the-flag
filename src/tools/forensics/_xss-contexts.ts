/**
 * Where does a reflected marker land in a page, and what got escaped around it?
 *
 * This is a deliberately small, heuristic HTML/JS scanner — enough to classify the injection
 * context of a reflection for a CTF, not a spec-compliant parser. The user pastes the response
 * source with a marker (e.g. `xMARKERx`) where their input came back, ideally followed by a probe
 * such as `'"<>` so the escaping of those characters can be read directly.
 */

export type XssContext =
  | 'html' // element content (text node)
  | 'attr-double' // inside a "double-quoted" attribute value
  | 'attr-single' // inside a 'single-quoted' attribute value
  | 'attr-unquoted' // inside an unquoted attribute value
  | 'tag' // inside a tag, between attributes (tag/attribute-name position)
  | 'event-handler' // inside an on* attribute (JavaScript in an attribute)
  | 'url' // inside a URL attribute value (href, src, action…)
  | 'js-string-single' // inside a '…' string in <script>
  | 'js-string-double' // inside a "…" string in <script>
  | 'js-string-template' // inside a `…` template string in <script>
  | 'js' // JavaScript code in <script>, not in a string
  | 'comment' // inside an <!-- HTML comment -->
  | 'css'; // inside <style> or a style="" attribute

export const SPECIAL = ['<', '>', '"', "'", '`'] as const;
export type Special = (typeof SPECIAL)[number];

export interface Escaping {
  /** Special characters that came back raw (usable to break out). */
  raw: Special[];
  /** Special characters that came back HTML-entity or backslash encoded (neutralised). */
  encoded: Special[];
}

export interface Occurrence {
  /** Byte offset of the marker in the input. */
  index: number;
  context: XssContext;
  /** The attribute or tag name involved, when the context is inside a tag. */
  attr?: string;
  /** A short slice of the input around the marker, for display. */
  snippet: string;
  escaping: Escaping;
  /** In an event handler: the JavaScript string the marker is in, if any. */
  quote?: Special;
}

/** Where a javascript: URL runs, per attribute. An <img src> or a <link href> never runs one. */
const URL_SINKS: Record<string, readonly string[]> = {
  href: ['a', 'area', 'base'],
  'xlink:href': ['a'],
  src: ['iframe', 'frame', 'embed'],
  action: ['form'],
  formaction: ['button', 'input'],
  data: ['object'],
};

type TagState = 'between' | 'name' | 'preval' | 'unquoted' | 'quoted';

interface Scan {
  region: 'text' | 'comment' | 'script' | 'style' | 'tag';
  /** For 'tag': the quote currently open around a quoted value, '' otherwise. */
  quote: '"' | "'" | '';
  /** For 'tag': whether the cursor is in (or about to start) an attribute value. */
  inValue: boolean;
  /** For 'tag': the attribute whose value/name we are in. */
  attr: string;
  /** For 'tag': the tag name. */
  tag: string;
  /** For 'tag' in a value: where that value starts. */
  valueAt: number;
}

const isNameChar = (c: string) => /[A-Za-z0-9:_-]/.test(c);

/** Left-to-right scan to find the state exactly at `at`. */
function scanTo(s: string, at: number): Scan {
  const st: Scan = { region: 'text', quote: '', inValue: false, attr: '', tag: '', valueAt: 0 };
  let tagState: TagState = 'between';
  let attrName = '';
  let i = 0;
  while (i < at) {
    const c = s[i]!;
    if (st.region === 'text') {
      if (s.startsWith('<!--', i)) {
        st.region = 'comment';
        i += 4;
        continue;
      }
      if (c === '<' && /[A-Za-z!/]/.test(s[i + 1] ?? '')) {
        let j = i + 1;
        if (s[j] === '/') j++;
        let name = '';
        while (j < s.length && isNameChar(s[j]!)) name += s[j++]!;
        st.region = 'tag';
        st.tag = name.toLowerCase();
        tagState = 'between';
        attrName = '';
        i = j;
        continue;
      }
      i++;
      continue;
    }
    if (st.region === 'comment') {
      if (s.startsWith('-->', i)) {
        st.region = 'text';
        i += 3;
      } else i++;
      continue;
    }
    if (st.region === 'script' || st.region === 'style') {
      const close = st.region === 'script' ? '</script' : '</style';
      if (s.slice(i, i + close.length).toLowerCase() === close) {
        st.region = 'text';
        i += close.length;
      } else i++;
      continue;
    }
    // region === 'tag' — a small sub-state machine.
    if (tagState === 'quoted') {
      if (c === st.quote) tagState = 'between';
      i++;
      continue;
    }
    if (tagState === 'unquoted') {
      if (/\s/.test(c)) tagState = 'between';
      else if (c === '>') closeTag(st);
      i++;
      continue;
    }
    if (c === '>') {
      closeTag(st);
      i++;
      continue;
    }
    if (tagState === 'preval') {
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        st.quote = c;
        tagState = 'quoted';
        st.valueAt = i + 1;
      } else {
        tagState = 'unquoted';
        st.quote = '';
        st.valueAt = i;
      }
      i++;
      continue;
    }
    // tagState 'between' or 'name'
    if (/\s/.test(c)) {
      tagState = 'between';
      i++;
      continue;
    }
    if (c === '=') {
      tagState = 'preval';
      st.quote = '';
      i++;
      st.valueAt = i;
      continue;
    }
    if (c === '"' || c === "'") {
      // A quote with no '=' (rare/malformed): treat as a quoted value.
      st.quote = c;
      tagState = 'quoted';
      i++;
      continue;
    }
    if (tagState !== 'name') {
      tagState = 'name';
      attrName = '';
    }
    attrName += c.toLowerCase();
    i++;
  }
  if (st.region === 'tag') {
    st.inValue = tagState === 'quoted' || tagState === 'unquoted' || tagState === 'preval';
    st.attr = st.inValue || tagState === 'name' ? attrName : '';
    if (!st.inValue) st.quote = '';
  }
  return st;
}

function closeTag(st: Scan): void {
  st.region = st.tag === 'script' ? 'script' : st.tag === 'style' ? 'style' : 'text';
}

/** Narrow a tag-region scan and a script-region scan to a precise XssContext. */
function refine(
  s: string,
  at: number,
  st: Scan,
): { context: XssContext; attr?: string; quote?: Special } {
  if (st.region === 'comment') return { context: 'comment' };
  if (st.region === 'style') return { context: 'css' };
  if (st.region === 'script') return { context: scriptStringState(s, at) };
  if (st.region === 'tag') {
    if (st.inValue) {
      const attr = st.attr;
      if (/^on/.test(attr)) {
        const quote = QUOTE_OF[stringState(s, st.valueAt, at)];
        return { context: 'event-handler', attr, quote };
      }
      // The scheme can only be chosen when the reflection starts the URL.
      if (URL_SINKS[attr]?.includes(st.tag) && !s.slice(st.valueAt, at).trim()) {
        return { context: 'url', attr };
      }
      if (attr === 'style') return { context: 'css', attr };
      if (st.quote === '"') return { context: 'attr-double', attr };
      if (st.quote === "'") return { context: 'attr-single', attr };
      return { context: 'attr-unquoted', attr };
    }
    return { context: 'tag', attr: st.tag };
  }
  return { context: 'html' };
}

/** Inside <script>: find the open string quote (if any) by scanning the script body to `at`. */
function scriptStringState(s: string, at: number): XssContext {
  // Find the start of the current script body.
  const before = s.slice(0, at).toLowerCase();
  const open = before.lastIndexOf('<script');
  const gt = open === -1 ? -1 : s.indexOf('>', open);
  return stringState(s, gt === -1 ? 0 : gt + 1, at);
}

/** The string literal open at `at`, reading JavaScript from `start`. */
function stringState(s: string, start: number, at: number): XssContext {
  let quote: '"' | "'" | '`' | '' = '';
  for (let i = start; i < at; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && s[i + 1] === '/') {
      const nl = s.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i);
      if (end === -1) break;
      i = end + 1;
    }
  }
  if (quote === '"') return 'js-string-double';
  if (quote === "'") return 'js-string-single';
  if (quote === '`') return 'js-string-template';
  return 'js';
}

const QUOTE_OF: Partial<Record<XssContext, Special>> = {
  'js-string-double': '"',
  'js-string-single': "'",
  'js-string-template': '`',
};

type How = 'raw' | 'entity' | 'backslash' | 'escape';
interface ProbeChar {
  ch: Special;
  how: How;
  /** Where the page continues after this character. */
  end: number;
}

/** One probe character, in any of the forms a page sends it back. */
const PROBE: { how: How; re: RegExp }[] = [
  { how: 'raw', re: /[<>"'`]/y },
  { how: 'backslash', re: /\\+["'`]/y },
  { how: 'entity', re: /&(?:lt|gt|quot|apos|#0*(?:34|39|60|62|96)|#x0*(?:22|27|3c|3e|60));/iy },
  { how: 'escape', re: /(?:%|\\x|\\u00)(?:22|27|3c|3e|60)/iy },
];
const NAMED: Record<string, Special> = { lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeProbe(how: How, text: string): Special {
  if (how === 'raw' || how === 'backslash') return text.at(-1) as Special;
  const named = /^&([a-z]+);$/i.exec(text);
  if (named) return NAMED[named[1]!.toLowerCase()]!;
  const decimal = /^&#(\d+);$/.exec(text);
  const code = decimal
    ? Number(decimal[1])
    : parseInt(/([0-9a-f]{2});?$/i.exec(text)?.[1] ?? '', 16);
  return String.fromCharCode(code) as Special;
}

/** The unbroken run of probe characters right after the marker. */
function readProbe(s: string): ProbeChar[] {
  const out: ProbeChar[] = [];
  let at = 0;
  for (;;) {
    let hit: ProbeChar | null = null;
    for (const { how, re } of PROBE) {
      re.lastIndex = at;
      const m = re.exec(s);
      if (!m) continue;
      hit = { ch: decodeProbe(how, m[0]), how, end: re.lastIndex };
      break;
    }
    if (!hit) return out;
    out.push(hit);
    at = hit.end;
  }
}

const IN_SCRIPT = new Set<XssContext>([
  'js-string-double',
  'js-string-single',
  'js-string-template',
]);

/**
 * Read how the probe characters came back in the text right after the marker. What the page itself
 * writes there (the quote that closes the value, the next tag) is not the probe: with the context
 * known, it is left out, so an escaped or absent probe never passes for a raw one.
 */
export function analyzeEscaping(trailing: string, context?: XssContext, quote?: Special): Escaping {
  const probe = readProbe(trailing);
  const delimiter = quote ?? (context && breakoutChar(context));
  if (delimiter && delimiter !== '<') {
    const last = probe.findLastIndex((p) => p.ch === delimiter && p.how === 'raw');
    const after = last === -1 ? '' : trailing.slice(probe[last]!.end);
    const closes =
      IN_SCRIPT.has(context!) || quote
        ? /^\s*(?:$|[;,)\]}+:?.&|="]|<\/script)/i
        : /^(?:\s*(?:$|\/?>)|\s+[^\s"'<>/=]+(?:[\s=>]|$))/;
    if (last !== -1 && closes.test(after)) probe.splice(last);
  }
  const raw: Special[] = [];
  const encoded: Special[] = [];
  for (const ch of SPECIAL) {
    const seen = probe.filter(
      (p) =>
        p.ch === ch &&
        // "<" that opens a tag is the page going on, not a lone probe character.
        !(context && ch === '<' && p.how === 'raw' && /^[a-z/!]/i.test(trailing.slice(p.end))),
    );
    // A backslash means nothing to HTML: \" still closes a double-quoted attribute. And in an
    // event handler the browser decodes &#39; before it reads the JavaScript: it stops nothing.
    const isRaw = (p: ProbeChar) =>
      p.how === 'raw' ||
      (p.how === 'entity' && quote !== undefined) ||
      (p.how === 'backslash' && context !== undefined && !IN_SCRIPT.has(context) && !quote);
    if (seen.some(isRaw)) raw.push(ch);
    else if (seen.length) encoded.push(ch);
  }
  return { raw, encoded };
}

const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 40;
const PROBE_AFTER = 200;

/** Every reflection of `marker`, classified, with the escaping of the probe that follows it. */
export function detectContexts(input: string, marker: string): Occurrence[] {
  if (!marker) return [];
  const out: Occurrence[] = [];
  let from = 0;
  for (;;) {
    const at = input.indexOf(marker, from);
    if (at === -1) break;
    const st = scanTo(input, at);
    const { context, attr, quote } = refine(input, at, st);
    const after = input.slice(at + marker.length, at + marker.length + PROBE_AFTER);
    const snippet = input
      .slice(Math.max(0, at - SNIPPET_BEFORE), at + marker.length + SNIPPET_AFTER)
      .replace(/\s+/g, ' ')
      .trim();
    out.push({
      index: at,
      context,
      attr,
      snippet,
      quote,
      escaping: analyzeEscaping(after, context, quote),
    });
    from = at + marker.length;
    if (out.length >= 200) break;
  }
  return out;
}

/** The character you must get through unescaped to break out of a context. */
export function breakoutChar(context: XssContext): Special | null {
  switch (context) {
    case 'attr-double':
    case 'js-string-double':
      return '"';
    case 'attr-single':
    case 'js-string-single':
      return "'";
    case 'js-string-template':
      return '`';
    case 'html':
    case 'comment':
      return '<';
    default:
      return null;
  }
}
