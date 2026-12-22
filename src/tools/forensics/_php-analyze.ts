/**
 * Static source→sink analysis of PHP. It is 100 % offline: it reads the code the user pastes and
 * nothing else — no request is made, no site is contacted, nothing is executed. It tracks tainted
 * data from a *source* (attacker input) to a *sink* (a dangerous operation), looking at what
 * sanitiser, if any, sits between them, and runs a set of pattern rules (type juggling, weak
 * randomness, unserialize, config, version) on top. Its taint tracking is intra-file and
 * best-effort: it follows plain `$x = …` assignments, concatenation and interpolation, so complex
 * inter-function or array-driven flows can escape it. Findings carry a confidence for that reason.
 *
 * Exploitation is described as a *payload family* (educational), never produced as a turnkey
 * exploit. The actively-exploited PHP2Shell CVEs (2026-109618/109619) are detection + patch advice
 * only; no proof of concept is emitted.
 */
import { lexPhp, type Token } from './_php-lex';

export type VulnClass =
  | 'lfi'
  | 'rfi'
  | 'cmd'
  | 'code'
  | 'unserialize'
  | 'sqli'
  | 'juggle'
  | 'upload'
  | 'ssrf'
  | 'rand'
  | 'password'
  | 'header'
  | 'xss'
  | 'config'
  | 'version';

export type Severity = 'P0' | 'P1' | 'P2' | 'P3';
export type Confidence = 'verified' | 'review';

export interface Finding {
  cls: VulnClass;
  severity: Severity;
  line: number;
  /** The offending source line, trimmed. */
  snippet: string;
  /** Sink reached (function / construct name), when the finding is a source→sink one. */
  sink?: string;
  /** Human "source → … → sink" trail — the "why exploitable". */
  path?: string;
  confidence: Confidence;
  /** Extra note: version-specific condition, CVE id, why a control is bypassable. */
  extra?: string;
}

export interface SafeSink {
  sink: string;
  line: number;
  /** Which sanitiser cleared it. */
  by: string;
  ctx: Context;
}

export interface Analysis {
  findings: Finding[];
  /** Sinks that were reached by tainted data but are refuted (adequate sanitiser present). */
  safe: SafeSink[];
  /** True if the input looked like PHP at all (an opening tag or `$`-variables). */
  isPhp: boolean;
  /** Magic methods seen in the file (feed POP-chain reasoning for unserialize). */
  magicMethods: string[];
  /** PHP version string seen in a pasted banner, if any (e.g. "5.6.40"). */
  versionBanner: string | null;
  /** How many findings were dropped past the cap. */
  capped: number;
}

type Context = 'lfi' | 'sql' | 'shell' | 'html' | 'code' | 'any';

const MAX_FINDINGS = 200;

const SUPERGLOBALS = new Set([
  '_GET',
  '_POST',
  '_REQUEST',
  '_COOKIE',
  '_FILES',
  '_SERVER',
  '_ENV',
  'GLOBALS',
  'HTTP_RAW_POST_DATA',
]);

/** Sanitisers: which context each one actually cleans, and whether it is only partial. */
interface Sanitizer {
  ctx: Context;
  weak?: boolean;
  note?: string;
  /** Position of the argument that asks for raw bytes: md5($x, true) can hold a quote. */
  rawArg?: number;
}
const SANITIZERS: Record<string, Sanitizer> = {
  intval: { ctx: 'any' },
  floatval: { ctx: 'any' },
  doubleval: { ctx: 'any' },
  settype: { ctx: 'any' },
  abs: { ctx: 'any' },
  ceil: { ctx: 'any' },
  floor: { ctx: 'any' },
  round: { ctx: 'any' },
  basename: { ctx: 'lfi', note: 'nullbyte' },
  realpath: { ctx: 'lfi', weak: true, note: 'webroot' },
  htmlspecialchars: { ctx: 'html' },
  htmlentities: { ctx: 'html' },
  strip_tags: { ctx: 'html', weak: true },
  escapeshellarg: { ctx: 'shell' },
  escapeshellcmd: { ctx: 'shell', weak: true },
  mysqli_real_escape_string: { ctx: 'sql' },
  mysql_real_escape_string: { ctx: 'sql' },
  mysql_escape_string: { ctx: 'sql', weak: true },
  pg_escape_string: { ctx: 'sql' },
  pg_escape_literal: { ctx: 'sql' },
  addslashes: { ctx: 'sql', weak: true },
  // Their result is a number, a yes/no or hex digits: nothing of the input is left in it.
  md5: { ctx: 'any', rawArg: 1 },
  sha1: { ctx: 'any', rawArg: 1 },
  hash: { ctx: 'any', rawArg: 2 },
  crc32: { ctx: 'any' },
  bin2hex: { ctx: 'any' },
  strlen: { ctx: 'any' },
  count: { ctx: 'any' },
  isset: { ctx: 'any' },
  empty: { ctx: 'any' },
};

/** $_SERVER entries the server fills in by itself: not attacker input. */
const SERVER_OWN =
  /^(DOCUMENT_ROOT|REMOTE_ADDR|REMOTE_PORT|SCRIPT_FILENAME|SERVER_(ADDR|PORT|SOFTWARE|ADMIN|SIGNATURE)|REQUEST_TIME(_FLOAT)?|GATEWAY_INTERFACE)$/;

/** Type casts, written `(int)$x`: clean every context (a number carries no payload). */
const CASTS = new Set(['int', 'integer', 'float', 'double', 'real', 'bool', 'boolean']);

interface SinkDef {
  cls: VulnClass;
  ctx: Context;
  severity: Severity;
  /** Only treat as a sink when written as a method call (`$x->query(`). */
  method?: boolean;
}

const SINKS: Record<string, SinkDef> = {
  include: { cls: 'lfi', ctx: 'lfi', severity: 'P0' },
  include_once: { cls: 'lfi', ctx: 'lfi', severity: 'P0' },
  require: { cls: 'lfi', ctx: 'lfi', severity: 'P0' },
  require_once: { cls: 'lfi', ctx: 'lfi', severity: 'P0' },
  readfile: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  file_get_contents: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  file: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  fopen: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  show_source: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  highlight_file: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  file_put_contents: { cls: 'lfi', ctx: 'lfi', severity: 'P1' },
  system: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  exec: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  shell_exec: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  passthru: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  popen: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  proc_open: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  pcntl_exec: { cls: 'cmd', ctx: 'shell', severity: 'P0' },
  eval: { cls: 'code', ctx: 'code', severity: 'P0' },
  assert: { cls: 'code', ctx: 'code', severity: 'P0' },
  create_function: { cls: 'code', ctx: 'code', severity: 'P0' },
  mysql_query: { cls: 'sqli', ctx: 'sql', severity: 'P0' },
  mysqli_query: { cls: 'sqli', ctx: 'sql', severity: 'P0' },
  pg_query: { cls: 'sqli', ctx: 'sql', severity: 'P0' },
  query: { cls: 'sqli', ctx: 'sql', severity: 'P0', method: true },
  multi_query: { cls: 'sqli', ctx: 'sql', severity: 'P0', method: true },
  prepare: { cls: 'sqli', ctx: 'sql', severity: 'P0', method: true },
  unserialize: { cls: 'unserialize', ctx: 'code', severity: 'P0' },
  move_uploaded_file: { cls: 'upload', ctx: 'any', severity: 'P1' },
  header: { cls: 'header', ctx: 'html', severity: 'P2' },
  echo: { cls: 'xss', ctx: 'html', severity: 'P2' },
  print: { cls: 'xss', ctx: 'html', severity: 'P2' },
};

/** Constructs whose argument may be written with no parentheses (`include $x;`). */
const PARENLESS = new Set(['include', 'include_once', 'require', 'require_once', 'echo', 'print']);

const HASH_FNS = new Set(['md5', 'sha1', 'crc32', 'crypt', 'hash']);

// ---------- token helpers ----------

const isVar = (t: Token | undefined, name?: string): t is Extract<Token, { kind: 'var' }> =>
  !!t && t.kind === 'var' && (name === undefined || t.name === name);
const isId = (t: Token | undefined): t is Extract<Token, { kind: 'id' }> => !!t && t.kind === 'id';
const isPunc = (t: Token | undefined, v: string): boolean =>
  !!t && t.kind === 'punc' && t.value === v;
const isOp = (t: Token | undefined, v: string): boolean => !!t && t.kind === 'op' && t.value === v;

/** Index of the punctuation matching the opener at `open` (same shape `( ) [ ] { }`). */
function matchPair(tokens: Token[], open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const openCh = tokens[open]!.kind === 'punc' ? (tokens[open] as { value: string }).value : '';
  const closeCh = pairs[openCh];
  if (!closeCh) return open;
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isPunc(t, openCh)) depth++;
    else if (isPunc(t, closeCh)) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

/** Render a source access as text: `$_GET` then its first `['key']` if it is a simple literal. */
function renderAccess(tokens: Token[], i: number): string {
  const v = tokens[i];
  if (!isVar(v)) return '';
  let out = `$${v.name}`;
  if (isPunc(tokens[i + 1], '[') && tokens[i + 2]?.kind === 'str' && isPunc(tokens[i + 3], ']')) {
    out += `['${(tokens[i + 2] as { str: { content: string } }).str.content}']`;
  }
  return out;
}

// ---------- taint ----------

/** One attacker-controlled value inside an expression, with what was applied to that value. */
interface Atom {
  origin: string;
  /** The variable it came through, for the trail. */
  varName: string | null;
  cleaned: Set<Context>;
  weak: Set<Context>;
  /** Notes attached to the sanitisers found (e.g. a basename nullbyte caveat). */
  notes: Set<string>;
  /** It went into a command, a file read or a query: what comes out is not the input itself. */
  viaSink: boolean;
}

/** Values kept per variable or expression: enough for any real line, bounded on a hostile one. */
const MAX_ATOMS = 32;
const MAX_REGION = 5000;

/**
 * Look at `file_get_contents('php://input')` and `getallheaders()` / `apache_request_headers()`:
 * request bodies and headers are attacker-controlled sources, not sinks.
 */
function sourceCall(tokens: Token[], i: number): string | null {
  const id = tokens[i];
  if (!isId(id)) return null;
  const name = id.lower;
  if (name === 'getallheaders' || name === 'apache_request_headers') return `${name}()`;
  if (name === 'file_get_contents' && isPunc(tokens[i + 1], '(')) {
    const arg = tokens[i + 2];
    if (arg?.kind === 'str' && /^php:\/\/input/i.test(arg.str.content)) return 'php://input';
  }
  return null;
}

/** The SQL quote left open after `text` (as written in the PHP source), starting from `open`. */
function sqlQuote(text: string, open: string): string {
  for (let i = 0; i < text.length; i++) {
    // \' and \" are PHP escapes: the SQL holds the bare quote.
    const c = text[i] === '\\' ? text[++i] : text[i];
    if (c !== "'" && c !== '"') continue;
    if (!open) open = c;
    else if (open === c) open = '';
  }
  return open;
}

/** End (exclusive) of the operand a cast applies to: `$x['a']->b`, `f(…)` or `(…)`. */
function operandEnd(tokens: Token[], i: number): number {
  let j = i;
  while (isOp(tokens[j], '@') || isOp(tokens[j], '-') || isOp(tokens[j], '+')) j++;
  if (isPunc(tokens[j], '(')) return matchPair(tokens, j) + 1;
  j++;
  for (;;) {
    if (isPunc(tokens[j], '[') || isPunc(tokens[j], '(')) j = matchPair(tokens, j) + 1;
    else if (isOp(tokens[j], '->') || isOp(tokens[j], '?->') || isOp(tokens[j], '::')) j += 2;
    else return Math.min(j, tokens.length);
  }
}

/** What covers a stretch of tokens: a sanitising call, a cast, or a call that consumes the input. */
interface Cover {
  start: number;
  end: number;
  by: Sanitizer | null;
}

/**
 * The attacker-controlled values of a token region [from, to), each with the sanitisers applied to
 * IT: `intval($_GET['a']) . $_GET['b']` holds one clean value and one that is not.
 */
function evalRegion(tokens: Token[], from: number, to: number, taint: Map<string, Atom[]>): Atom[] {
  const atoms: Atom[] = [];
  let covers: Cover[] = [];
  let quote = '';
  let literal = false;
  const add = (base: Omit<Atom, 'varName'>, varName: string | null, at: number, sql: string) => {
    if (atoms.length >= MAX_ATOMS) return;
    const atom: Atom = {
      origin: base.origin,
      varName,
      cleaned: new Set(base.cleaned),
      weak: new Set(base.weak),
      notes: new Set(base.notes),
      viaSink: base.viaSink,
    };
    let start = at;
    for (const c of covers) {
      start = Math.min(start, c.start);
      if (!c.by) atom.viaSink = true;
      else {
        (c.by.weak ? atom.weak : atom.cleaned).add(c.by.ctx);
        if (c.by.note) atom.notes.add(c.by.note);
      }
    }
    // Escaping quotes protects nothing where the SQL has no quote around the value (id=1 OR 1=1).
    const joined = literal && (tokens[at]!.kind === 'str' || isOp(tokens[start - 1], '.'));
    if (joined && !sql && atom.cleaned.delete('sql')) atom.weak.add('sql');
    atoms.push(atom);
  };
  const fresh = (origin: string): Omit<Atom, 'varName'> => ({
    origin,
    cleaned: new Set(),
    weak: new Set(),
    notes: new Set(),
    viaSink: false,
  });
  const addVar = (name: string, origin: string, at: number, sql: string) => {
    if (SUPERGLOBALS.has(name)) {
      const key = /^\$_SERVER\[['"]?(\w+)/.exec(origin)?.[1];
      if (!key || !SERVER_OWN.test(key)) add(fresh(origin), null, at, sql);
      return;
    }
    for (const known of taint.get(name) ?? []) add(known, name, at, sql);
  };

  const last = Math.min(to, from + MAX_REGION);
  for (let i = from; i < last; i++) {
    const t = tokens[i]!;
    if (covers.length) covers = covers.filter((c) => c.end > i);
    if (isId(t) && isPunc(tokens[i + 1], '(') && !isMember(tokens, i)) {
      const close = matchPair(tokens, i + 1);
      const s = Object.hasOwn(SANITIZERS, t.lower) ? SANITIZERS[t.lower]! : null;
      const raw =
        s?.rawArg !== undefined &&
        splitArgs(tokens, i + 2, close)[s.rawArg]?.some((x) => isId(x) && x.lower === 'true');
      if (s && !raw) covers.push({ start: i, end: close, by: s });
      const src = sourceCall(tokens, i);
      if (src) add(fresh(src), null, i, quote);
      else if (/^(cmd|lfi|sqli)$/.test(sinkOf(t.lower)?.cls ?? '')) {
        covers.push({ start: i, end: close, by: null });
      }
    }
    const cast = tokens[i + 1];
    if (isPunc(t, '(') && isId(cast) && CASTS.has(cast.lower) && isPunc(tokens[i + 2], ')')) {
      covers.push({ start: i, end: operandEnd(tokens, i + 3), by: { ctx: 'any' } });
    }
    if (isVar(t)) addVar(t.name, renderAccess(tokens, i), i, quote);
    if (t.kind === 'str') {
      const { content, interp } = t.str;
      literal = true;
      let done = 0;
      if (interp) {
        for (const m of content.matchAll(INTERPOLATED)) {
          quote = sqlQuote(content.slice(done, m.index), quote);
          done = m.index + m[0].length;
          addVar(m[1]!, `$${m[1]!}${m[2] ? `['${m[2]}']` : ''}`, i, quote);
        }
      }
      quote = sqlQuote(content.slice(done), quote);
    }
  }
  return atoms;
}

/** `$name`, `{$name…`, `${name}` in a double-quoted string, with a simple `[key]` when there is one. */
const INTERPOLATED =
  /(?<!\\)\$\{?([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)(?:\[['"]?(\w+)['"]?\])?/g;

/** The name after `->`, `::`, `function` or `new` is not the built-in function of that name. */
function isMember(tokens: Token[], i: number): boolean {
  const p = tokens[i - 1];
  return (
    isOp(p, '->') ||
    isOp(p, '?->') ||
    isOp(p, '::') ||
    (isId(p) && (p.lower === 'function' || p.lower === 'new'))
  );
}

const sinkOf = (name: string): SinkDef | undefined =>
  Object.hasOwn(SINKS, name) ? SINKS[name] : undefined;

/** Is context `ctx` adequately cleaned for this value? */
function cleared(a: Atom, ctx: Context): boolean {
  if (ctx === 'code') return false; // nothing makes eval()/unserialize() of input safe
  return a.cleaned.has('any') || a.cleaned.has(ctx);
}
function clearedWeak(a: Atom, ctx: Context): boolean {
  return a.weak.has(ctx) || a.weak.has('any');
}

// ---------- the forward pass: assignments + sinks ----------

interface Ctx {
  tokens: Token[];
  lines: string[];
  taint: Map<string, Atom[]>;
  findings: Finding[];
  /** The finding of each (class, line). */
  byLine: Map<string, Finding>;
  safe: SafeSink[];
}

const snippetAt = (lines: string[], line: number): string =>
  (lines[line - 1] ?? '').trim().slice(0, 200);

function pushFinding(c: Ctx, f: Finding): void {
  // One finding per (class, line): keep the most severe / most confident.
  const key = `${f.cls}:${f.line}`;
  const existing = c.byLine.get(key);
  if (!existing) {
    c.byLine.set(key, f);
    c.findings.push(f);
    return;
  }
  const rank = (x: Finding) =>
    'P0P1P2P3'.indexOf(x.severity) + (x.confidence === 'verified' ? 0 : 1);
  if (rank(f) < rank(existing)) Object.assign(existing, f);
}

/** The region of a sink's first argument (inside parens, or up to `;` when written bare). */
function sinkArgRegion(
  tokens: Token[],
  i: number,
  parenless: boolean,
): { from: number; to: number; next: number; hadParen: boolean; closeIdx: number } | null {
  if (isPunc(tokens[i + 1], '(')) {
    const close = matchPair(tokens, i + 1);
    return { from: i + 2, to: close, next: close + 1, hadParen: true, closeIdx: close };
  }
  if (!parenless) return null;
  let j = i + 1;
  while (j < tokens.length && !isPunc(tokens[j], ';')) j++;
  return { from: i + 1, to: j, next: j, hadParen: false, closeIdx: j };
}

function handleSink(c: Ctx, i: number, def: SinkDef, name: string): void {
  const { tokens } = c;
  // Method sinks only count after `->` (so `$db->query` matches, a bare query() does not).
  if (def.method ? !isOp(tokens[i - 1], '->') : isMember(tokens, i)) return;
  // A non-method function sink needs parentheses unless it is a bare-allowed construct.
  const region = sinkArgRegion(tokens, i, PARENLESS.has(name));
  if (!region) return;
  const values = evalRegion(tokens, region.from, region.to, c.taint).filter(
    // Printing what a command or a file gave is not printing the input.
    (a) => !(a.viaSink && def.ctx === 'html'),
  );
  if (!values.length) return;

  const line = tokens[i]!.line;
  // unserialize(input, ['allowed_classes'=>…]) is safe.
  if (def.cls === 'unserialize' && region.hadParen) {
    const rest = tokens.slice(region.from, region.closeIdx);
    if (rest.some((t) => t.kind === 'str' && /allowed_classes/i.test(t.str.content))) {
      c.safe.push({ sink: name, line, by: 'allowed_classes', ctx: def.ctx });
      return;
    }
  }

  // The worst value decides: one that nothing cleans, else one that a weak control cleans.
  const open = values.filter((a) => !cleared(a, def.ctx));
  const r = open.find((a) => !clearedWeak(a, def.ctx)) ?? open[0];
  if (!r) {
    const by = [...new Set(values.flatMap((a) => [...a.cleaned]))].join(',');
    c.safe.push({ sink: name, line, by, ctx: def.ctx });
    return;
  }

  const trail = r.varName ? `${r.origin} → $${r.varName} → ${name}()` : `${r.origin} → ${name}()`;
  const weak = clearedWeak(r, def.ctx);
  const extras: string[] = [];
  if (weak) extras.push('weak-sanitizer');
  if (def.cls === 'lfi') {
    extras.push('lfi-wrappers');
    if (r.notes.has('nullbyte')) extras.push('nullbyte');
  }
  if (def.cls === 'lfi' && /^(include|include_once|require|require_once)$/.test(name))
    extras.push('rfi');
  pushFinding(c, {
    cls: def.cls,
    severity: def.severity,
    line,
    snippet: snippetAt(c.lines, line),
    sink: name,
    path: trail,
    confidence: weak ? 'review' : 'verified',
    extra: extras.length ? extras.join(' ') : undefined,
  });
}

/** `$x = …`, `$x .= …`, `$x[...] = …`: taint (or clear) the left-hand variable. */
function handleAssign(c: Ctx, i: number): void {
  const { tokens } = c;
  const target = tokens[i];
  if (!isVar(target) || SUPERGLOBALS.has(target.name)) return;
  let j = i + 1;
  // Skip a single `[...]` subscript on the left-hand side.
  const element = isPunc(tokens[j], '[');
  if (element) j = matchPair(tokens, j) + 1;
  const append = isOp(tokens[j], '.=');
  if (!isOp(tokens[j], '=') && !append) return;
  assign(c, [target.name], evalRegion(tokens, j + 1, exprEnd(tokens, j + 1), c.taint), {
    // Only `$x = …` replaces the whole value.
    keep: append || element,
  });
}

/** `list($a, $b) = …`, `[$a, $b] = …` and `foreach (… as $k => $v)`: several targets at once. */
function handleUnpack(c: Ctx, i: number): void {
  const { tokens } = c;
  const t = tokens[i];
  if (isId(t) && t.lower === 'foreach' && isPunc(tokens[i + 1], '(')) {
    const close = matchPair(tokens, i + 1);
    let as = i + 2;
    while (as < close && !(isId(tokens[as]) && (tokens[as] as { lower: string }).lower === 'as')) {
      as++;
    }
    assign(c, varNames(tokens, as, close), evalRegion(tokens, i + 2, as, c.taint));
    return;
  }
  const open = isId(t) && t.lower === 'list' ? i + 1 : i;
  if (!isPunc(tokens[open], open === i ? '[' : '(')) return;
  // `$x[…] = ` is an element, not a destructuring.
  const before = tokens[i - 1];
  if (open === i && before && !(before.kind === 'punc' && /[;{}(]/.test(before.value))) return;
  const close = matchPair(tokens, open);
  if (!isOp(tokens[close + 1], '=')) return;
  const values = evalRegion(tokens, close + 2, exprEnd(tokens, close + 2), c.taint);
  assign(c, varNames(tokens, open + 1, close), values);
}

function assign(c: Ctx, names: string[], values: Atom[], opts: { keep?: boolean } = {}): void {
  for (const name of names) {
    const kept = opts.keep ? (c.taint.get(name) ?? []) : [];
    const all = [...kept, ...values].slice(0, MAX_ATOMS);
    if (all.length) c.taint.set(name, all);
    else c.taint.delete(name); // plain re-assignment to a clean value clears the taint
  }
}

/** End of the expression at `from`: its `;`, or the bracket that closes what holds it. */
function exprEnd(tokens: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isPunc(t, '(') || isPunc(t, '[') || isPunc(t, '{')) depth++;
    else if (isPunc(t, ')') || isPunc(t, ']') || isPunc(t, '}')) {
      if (--depth < 0) return i;
    } else if (isPunc(t, ';') && depth === 0) return i;
  }
  return tokens.length;
}

const varNames = (tokens: Token[], from: number, to: number): string[] =>
  tokens
    .slice(from, to)
    .filter((t) => isVar(t))
    .map((t) => t.name)
    .filter((n) => !SUPERGLOBALS.has(n));

/** First simple (non-superglobal) variable inside a call argument region. */
function firstLocalVar(tokens: Token[], from: number, to: number): string | null {
  for (let i = from; i < to; i++) {
    const t = tokens[i];
    if (isVar(t) && !SUPERGLOBALS.has(t.name)) return t.name;
  }
  return null;
}

/**
 * A validating guard narrows a tainted variable so the branch it guards is safe:
 * `in_array($x, $w, true)` (strict whitelist), `ctype_*($x)`, anchored `preg_match('/^…$/', $x)`.
 * Processed in source order, so the guard clears the variable before the sink it protects. This is
 * a heuristic (no real branch scope): a bypass in an `else` branch can escape it.
 */
function handleGuard(c: Ctx, i: number): void {
  const { tokens } = c;
  const id = tokens[i];
  if (!isId(id) || !isPunc(tokens[i + 1], '(')) return;
  const close = matchPair(tokens, i + 1);
  const name = id.lower;
  const clean = (v: string | null, weak: boolean) => {
    if (!v) return;
    // New sets: the same value may also be held, unchecked, by another variable.
    const cur = c.taint.get(v);
    if (!cur) return;
    c.taint.set(
      v,
      cur.map((a) =>
        weak
          ? { ...a, weak: new Set([...a.weak, 'any' as const]) }
          : { ...a, cleaned: new Set([...a.cleaned, 'any' as const]) },
      ),
    );
  };
  if ((name === 'in_array' || name === 'array_search') && isPunc(tokens[i + 1], '(')) {
    const args = splitArgs(tokens, i + 2, close);
    const strict = args[2]?.some((x) => isId(x) && x.lower === 'true');
    if (strict) clean(firstLocalVar(tokens, i + 2, close), false);
  } else if (/^ctype_(alnum|alpha|digit|xdigit|lower|upper)$/.test(name)) {
    clean(firstLocalVar(tokens, i + 2, close), false);
  } else if (name === 'preg_match') {
    const pat = tokens[i + 2];
    const anchored = pat?.kind === 'str' && coversWhole(pat.str.content);
    const args = splitArgs(tokens, i + 2, close);
    const subject = args[1] ? firstLocalVar(tokens, i + 2, close) : null;
    clean(subject, !anchored);
  }
}

/** Does this pattern accept the whole string or nothing? `/m`, `^a|b$` and `.*` let the rest in. */
function coversWhole(pattern: string): boolean {
  const m = /^\s*([^\w\s\\])([^]*)[^\w\s\\]([a-zA-Z]*)$/.exec(pattern);
  if (!m || m[3]!.includes('m')) return false;
  let body = m[2]!;
  if (!/^(\^|\\A)/.test(body) || !/(\$|\\z|\\Z)$/.test(body)) return false;
  if (/(^|[^\\])\.[*+{]/.test(body)) return false;
  body = body.replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
  for (let was = ''; was !== body;) {
    was = body;
    body = body.replace(/\([^()]*\)/g, '');
  }
  return !body.includes('|');
}

function forwardPass(c: Ctx): void {
  const { tokens } = c;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    // Record taint from an assignment, but keep scanning its right-hand side: a sink can sit there
    // (`$out = system($_GET['c']);`, `$o = unserialize($_POST['x']);`, a backtick command).
    if (isVar(t)) handleAssign(c, i);
    else handleUnpack(c, i);
    if (isId(t)) {
      handleGuard(c, i);
      // $pdo->exec() runs SQL; the exec() function runs a command.
      const name = t.lower === 'exec' && isOp(tokens[i - 1], '->') ? 'query' : t.lower;
      const def = sinkOf(name);
      // The argument is scanned too: `echo shell_exec($_GET['c'])` holds two sinks.
      if (def) handleSink(c, i, def, t.lower);
    }
    // Backtick shell: `… $cmd …` with an interpolated tainted / superglobal variable.
    if (t.kind === 'backtick') {
      const vars = t.str.vars;
      const tainted = vars.find((v) => SUPERGLOBALS.has(v) || c.taint.has(v));
      if (tainted) {
        const known = c.taint.get(tainted);
        pushFinding(c, {
          cls: 'cmd',
          severity: 'P0',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          sink: '`…`',
          path: `${known?.[0]?.origin ?? `$${tainted}`} → \`…\``,
          confidence: 'verified',
        });
      }
    }
  }
}

// ---------- pattern rules (context-free) ----------

function patternRules(c: Ctx, src: string): string[] {
  const { tokens } = c;
  const magic: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    // Magic methods present (feeds the unserialize POP-chain note).
    if (
      isId(t) &&
      /^__(wakeup|destruct|tostring|get|set|call|callstatic|invoke|construct)$/.test(t.lower)
    ) {
      magic.push(t.name);
    }
    // Loose comparison == / != — type juggling and magic hashes.
    if (isOp(t, '==') || isOp(t, '!=')) {
      const left = tokens[i - 1];
      const right = tokens[i + 1];
      const isMagicStr = (x: Token | undefined) =>
        !!x && x.kind === 'str' && /^0e\d+$/i.test(x.str.content);
      // `md5(...) == "0e..."` or a bare 0e-string comparison: magic hash.
      if (isMagicStr(left) || isMagicStr(right)) {
        pushFinding(c, {
          cls: 'juggle',
          severity: 'P1',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          path: 'magic-hash',
          confidence: 'verified',
          extra: '0e',
        });
        continue;
      }
      // A hash function on either side compared loosely: type juggling on a digest.
      const leftHash = isPunc(left, ')') && hashBefore(tokens, i - 1);
      const rightHash = isId(right) && HASH_FNS.has(right.lower) && isPunc(tokens[i + 2], '(');
      if (leftHash || rightHash) {
        pushFinding(c, {
          cls: 'juggle',
          severity: 'P1',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          path: 'loose-hash-compare',
          confidence: 'review',
        });
      }
    }
    // strcmp / strcasecmp used as a boolean (auth bypass with an array argument).
    if (
      isId(t) &&
      (t.lower === 'strcmp' || t.lower === 'strcasecmp') &&
      isPunc(tokens[i + 1], '(')
    ) {
      pushFinding(c, {
        cls: 'juggle',
        severity: 'P1',
        line: t.line,
        snippet: snippetAt(c.lines, t.line),
        path: 'strcmp',
        confidence: 'review',
      });
    }
    // in_array / array_search without the strict third argument.
    if (
      isId(t) &&
      (t.lower === 'in_array' || t.lower === 'array_search') &&
      isPunc(tokens[i + 1], '(')
    ) {
      const close = matchPair(tokens, i + 1);
      const args = splitArgs(tokens, i + 2, close);
      if (args.length < 3 || !args[2]!.some((x) => isId(x) && x.lower === 'true')) {
        pushFinding(c, {
          cls: 'juggle',
          severity: 'P2',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          path: 'loose-in-array',
          confidence: 'review',
        });
      }
    }
    // Weak randomness for a secret.
    if (
      isId(t) &&
      /^(rand|mt_rand|uniqid|lcg_value|mt_srand|srand)$/.test(t.lower) &&
      isPunc(tokens[i + 1], '(')
    ) {
      pushFinding(c, {
        cls: 'rand',
        severity: 'P2',
        line: t.line,
        snippet: snippetAt(c.lines, t.line),
        path: t.lower,
        confidence: 'review',
      });
    }
    // Variable extraction from a request.
    if (isId(t) && t.lower === 'extract' && isPunc(tokens[i + 1], '(')) {
      const close = matchPair(tokens, i + 1);
      const inner = tokens.slice(i + 2, close);
      if (inner.some((x) => isVar(x) && SUPERGLOBALS.has(x.name))) {
        pushFinding(c, {
          cls: 'code',
          severity: 'P1',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          sink: 'extract',
          path: 'extract(request)',
          confidence: 'verified',
        });
      }
    }
    // parse_str without the second (output) argument writes into local scope.
    if (isId(t) && t.lower === 'parse_str' && isPunc(tokens[i + 1], '(')) {
      const close = matchPair(tokens, i + 1);
      if (splitArgs(tokens, i + 2, close).length < 2) {
        pushFinding(c, {
          cls: 'code',
          severity: 'P1',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          sink: 'parse_str',
          path: 'parse_str(1-arg)',
          confidence: 'review',
        });
      }
    }
    // preg_replace with the /e modifier (code execution, PHP < 7).
    if (isId(t) && t.lower === 'preg_replace' && isPunc(tokens[i + 1], '(')) {
      const pat = tokens[i + 2];
      if (pat?.kind === 'str' && /^(.).*\1[a-z]*e[a-z]*$/i.test(pat.str.content.trim())) {
        pushFinding(c, {
          cls: 'code',
          severity: 'P0',
          line: t.line,
          snippet: snippetAt(c.lines, t.line),
          sink: 'preg_replace',
          path: 'preg_replace /e',
          confidence: 'verified',
          extra: 'php7',
        });
      }
    }
    // curl_setopt(…, CURLOPT_URL, $tainted) — SSRF.
    if (isId(t) && t.lower === 'curl_setopt' && isPunc(tokens[i + 1], '(')) {
      const close = matchPair(tokens, i + 1);
      const args = splitArgs(tokens, i + 2, close);
      const opt = args[1];
      if (opt?.some((x) => isId(x) && x.lower === 'curlopt_url')) {
        const r = evalRegion(tokens, i + 2, close, c.taint).find((a) => !cleared(a, 'any'));
        if (r)
          pushFinding(c, {
            cls: 'ssrf',
            severity: 'P1',
            line: t.line,
            snippet: snippetAt(c.lines, t.line),
            sink: 'curl_setopt',
            path: `${r.origin} → CURLOPT_URL`,
            confidence: 'verified',
          });
      }
    }
  }

  // Password hashing with a broken digest, when the line is about a password.
  const lines = c.lines;
  for (let n = 0; n < lines.length; n++) {
    const ln = lines[n]!;
    if (
      /\b(md5|sha1)\s*\(/i.test(ln) &&
      /\b(pass|passwd|password|pwd|mot_de_passe|motdepasse)\b/i.test(ln)
    ) {
      pushFinding(c, {
        cls: 'password',
        severity: 'P1',
        line: n + 1,
        snippet: ln.trim().slice(0, 200),
        path: 'weak-password-hash',
        confidence: 'review',
      });
    }
  }

  // php.ini directives pasted alongside (or instead of) code.
  const iniRe =
    /^[ \t]*(allow_url_include|allow_url_fopen|register_globals|display_errors|expose_php|enable_dl|session\.upload_progress\.enabled)\s*=\s*(On|1|true)\b/gim;
  let line = 1;
  let counted = 0;
  for (const m of src.matchAll(iniRe)) {
    for (; counted < m.index; counted++) if (src[counted] === '\n') line++;
    pushFinding(c, {
      cls: 'config',
      severity: m[1]!.toLowerCase().startsWith('allow_url') ? 'P1' : 'P2',
      line,
      snippet: m[0].trim(),
      path: m[1]!,
      confidence: 'verified',
    });
  }

  return [...new Set(magic)];
}

function hashBefore(tokens: Token[], closeParen: number): boolean {
  // tokens[closeParen] is ')': find its opener and the id just before it.
  for (let d = 0, i = closeParen; i >= 0 && closeParen - i < MAX_REGION; i--) {
    if (isPunc(tokens[i], ')')) d++;
    else if (isPunc(tokens[i], '(')) {
      d--;
      if (d === 0) {
        const name = tokens[i - 1];
        return isId(name) && HASH_FNS.has(name.lower);
      }
    }
  }
  return false;
}

function splitArgs(tokens: Token[], from: number, to: number): Token[][] {
  const out: Token[][] = [];
  let cur: Token[] = [];
  let depth = 0;
  for (let i = from; i < to; i++) {
    const t = tokens[i]!;
    if (isPunc(t, '(') || isPunc(t, '[') || isPunc(t, '{')) depth++;
    else if (isPunc(t, ')') || isPunc(t, ']') || isPunc(t, '}')) depth--;
    if (isPunc(t, ',') && depth === 0) {
      out.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) out.push(cur);
  return out;
}

// ---------- version banner ----------

function versionBanner(src: string): string | null {
  const m =
    /PHP\/(\d+\.\d+(?:\.\d+)?)/i.exec(src) ??
    /X-Powered-By:\s*PHP\/(\d+\.\d+(?:\.\d+)?)/i.exec(src);
  return m ? m[1]! : null;
}

// ---------- entry point ----------

export function analyze(src: string): Analysis {
  const tokens = lexPhp(src);
  const lines = src.split(/\r?\n/);
  const c: Ctx = { tokens, lines, taint: new Map(), findings: [], byLine: new Map(), safe: [] };
  const isPhp = /<\?(php|=)?/.test(src) || tokens.some((t) => t.kind === 'var');

  forwardPass(c);
  const magicMethods = patternRules(c, src);

  // Sort: severity first, then line.
  const rank: Record<Severity, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  c.findings.sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line);
  const capped = Math.max(0, c.findings.length - MAX_FINDINGS);

  return {
    findings: c.findings.slice(0, MAX_FINDINGS),
    safe: c.safe,
    isPhp,
    magicMethods,
    versionBanner: versionBanner(src),
    capped,
  };
}
