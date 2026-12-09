import { ToolError } from '../../core/errors';
import { toolT } from '../../i18n/tool-text';

const T = toolT('prog-calc');

export const MAX_BITS = 1_000_000;

export type BareBase = 'decimal' | 'hex';

export interface LiteralTok {
  kind: 'num';
  /** The literal as written. */
  text: string;
  value: bigint;
  /** 0x / 0b / 0o / 'c' prefix or a trailing h (not a plain number). */
  prefixed: boolean;
  /** 0x / 0b / 0o only (the forms detect() trusts on their own). */
  radixPrefix: boolean;
  pos: number;
}
export interface OpTok {
  kind: 'op';
  text: string;
  pos: number;
  /** Whitespace on both sides. */
  spaced: boolean;
}
export interface ParenTok {
  kind: 'paren';
  text: '(' | ')';
  pos: number;
}
export type Tok = LiteralTok | OpTok | ParenTok;

const OPS = ['**', '<<', '>>', '+', '-', '*', '/', '%', '&', '|', '^', '~'];

/** Typographic operators become ASCII; a trailing "= ?" is dropped. */
export function normalizeExpr(line: string): string {
  return line
    .replace(/[−–—]/g, '-')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/\s*=\s*\??\s*$/, '')
    .trim();
}

function cleanDigits(body: string, token: string, pos: number): string {
  if (body === '' || body.startsWith('_') || body.endsWith('_') || body.includes('__'))
    throw new ToolError(T('error.badToken', { token, pos }));
  return body.replace(/_/g, '');
}

function parseLiteral(word: string, pos: number, bare: BareBase): LiteralTok {
  const make = (value: bigint, prefixed: boolean, radixPrefix: boolean): LiteralTok => ({
    kind: 'num',
    text: word,
    value,
    prefixed,
    radixPrefix,
    pos,
  });
  const bad = () => new ToolError(T('error.badToken', { token: word, pos }));
  const pre = word.match(/^0([xXbBoO])(.*)$/);
  if (pre) {
    const kind = pre[1]!.toLowerCase();
    const re = kind === 'x' ? /^[0-9a-f_]*$/i : kind === 'b' ? /^[01_]*$/ : /^[0-7_]*$/;
    if (re.test(pre[2]!)) {
      return make(BigInt(`0${kind}${cleanDigits(pre[2]!, word, pos)}`), true, true);
    }
  }
  const suffix = word.match(/^([0-9][0-9a-f_]*)[hH]$/i);
  if (suffix) return make(BigInt(`0x${cleanDigits(suffix[1]!, word, pos)}`), true, false);
  if (bare === 'hex') {
    if (!/^[0-9a-f_]+$/i.test(word)) throw bad();
    return make(BigInt(`0x${cleanDigits(word, word, pos)}`), false, false);
  }
  if (!/^[0-9_]+$/.test(word)) throw bad();
  return make(BigInt(cleanDigits(word, word, pos)), false, false);
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '0': '\0',
  '\\': '\\',
  "'": "'",
};

export function tokenize(src: string, bare: BareBase): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      toks.push({ kind: 'paren', text: ch, pos: i + 1 });
      i++;
      continue;
    }
    if (ch === "'") {
      const m = src.slice(i).match(/^'(\\.|[^\\'])'/u);
      if (!m) throw new ToolError(T('error.badToken', { token: src.slice(i, i + 4), pos: i + 1 }));
      const inner = m[1]!;
      const c = inner.startsWith('\\') ? ESCAPES[inner[1]!] : inner;
      if (c === undefined) throw new ToolError(T('error.badToken', { token: m[0], pos: i + 1 }));
      toks.push({
        kind: 'num',
        text: m[0],
        value: BigInt(c.codePointAt(0)!),
        prefixed: true,
        radixPrefix: false,
        pos: i + 1,
      });
      i += m[0].length;
      continue;
    }
    if (/[0-9A-Za-z_]/.test(ch)) {
      const m = src.slice(i).match(/^[0-9A-Za-z_]+/)!;
      toks.push(parseLiteral(m[0], i + 1, bare));
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ToolError(T('error.badToken', { token: ch, pos: i + 1 }));
    toks.push({
      kind: 'op',
      text: op,
      pos: i + 1,
      spaced:
        (i === 0 || /\s/.test(src[i - 1]!)) &&
        (i + op.length >= src.length || /\s/.test(src[i + op.length]!)),
    });
    i += op.length;
  }
  return toks;
}

// ---------- parser ----------

export type Node =
  | { t: 'num'; tok: LiteralTok }
  | { t: 'un'; op: string; arg: Node; pos: number }
  | { t: 'bin'; op: string; l: Node; r: Node; pos: number };

/** Python precedence, lowest first. `**` is handled apart (right-associative, binds tighter than unary on its left). */
const LEVELS: string[][] = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];

export function parse(toks: Tok[]): Node {
  let p = 0;
  const peek = () => toks[p];
  const unexpected = (tok: Tok | undefined): ToolError =>
    tok
      ? new ToolError(T('error.unexpected', { token: tok.text, pos: tok.pos }))
      : new ToolError(T('error.unexpectedEnd'));

  function level(n: number): Node {
    if (n === LEVELS.length) return unary();
    let left = level(n + 1);
    for (;;) {
      const tok = peek();
      if (tok?.kind === 'op' && LEVELS[n]!.includes(tok.text)) {
        p++;
        left = { t: 'bin', op: tok.text, l: left, r: level(n + 1), pos: tok.pos };
      } else return left;
    }
  }
  function unary(): Node {
    const tok = peek();
    if (tok?.kind === 'op' && (tok.text === '-' || tok.text === '+' || tok.text === '~')) {
      p++;
      return { t: 'un', op: tok.text, arg: unary(), pos: tok.pos };
    }
    return power();
  }
  function power(): Node {
    const base = primary();
    const tok = peek();
    if (tok?.kind === 'op' && tok.text === '**') {
      p++;
      return { t: 'bin', op: '**', l: base, r: unary(), pos: tok.pos };
    }
    return base;
  }
  function primary(): Node {
    const tok = peek();
    if (!tok) throw unexpected(undefined);
    if (tok.kind === 'num') {
      p++;
      return { t: 'num', tok };
    }
    if (tok.kind === 'paren' && tok.text === '(') {
      p++;
      const inner = level(0);
      const close = peek();
      if (!close || close.kind !== 'paren' || close.text !== ')')
        throw new ToolError(T('error.unbalanced', { pos: tok.pos }));
      p++;
      return inner;
    }
    if (tok.kind === 'paren') throw new ToolError(T('error.unbalanced', { pos: tok.pos }));
    throw unexpected(tok);
  }

  if (toks.length === 0) throw new ToolError(T('error.empty'));
  const tree = level(0);
  const rest = peek();
  if (rest) {
    if (rest.kind === 'paren') throw new ToolError(T('error.unbalanced', { pos: rest.pos }));
    throw unexpected(rest);
  }
  return tree;
}

// ---------- evaluation ----------

export interface Width {
  bits: number | null;
  signed: boolean;
}

export interface Division {
  a: bigint;
  b: bigint;
  q: bigint;
  r: bigint;
}

export const bitLength = (n: bigint): number =>
  n === 0n ? 1 : (n < 0n ? -n : n).toString(2).length;

function wrap(v: bigint, w: Width): bigint {
  if (w.bits === null) return v;
  return w.signed ? BigInt.asIntN(w.bits, v) : BigInt.asUintN(w.bits, v);
}

export function evaluate(node: Node, w: Width, divisions: Division[]): bigint {
  const fit = (v: bigint): bigint => {
    if (w.bits === null && bitLength(v) > MAX_BITS)
      throw new ToolError(T('error.tooBig', { max: MAX_BITS }));
    return wrap(v, w);
  };
  switch (node.t) {
    case 'num':
      return fit(node.tok.value);
    case 'un': {
      const a = evaluate(node.arg, w, divisions);
      return fit(node.op === '-' ? -a : node.op === '~' ? ~a : a);
    }
    case 'bin': {
      const a = evaluate(node.l, w, divisions);
      const b = evaluate(node.r, w, divisions);
      switch (node.op) {
        case '+':
          return fit(a + b);
        case '-':
          return fit(a - b);
        case '*':
          return fit(a * b);
        case '/':
        case '%': {
          if (b === 0n) throw new ToolError(T('error.divZero', { pos: node.pos }));
          const q = a / b;
          const r = a % b;
          if (r !== 0n) divisions.push({ a, b, q, r });
          return fit(node.op === '/' ? q : r);
        }
        case '**': {
          if (b < 0n) throw new ToolError(T('error.negExp', { pos: node.pos }));
          const mag = a < 0n ? -a : a;
          if (
            mag > 1n &&
            (b > BigInt(MAX_BITS) || BigInt(bitLength(mag) - 1) * b > BigInt(MAX_BITS))
          )
            throw new ToolError(T('error.tooBig', { max: MAX_BITS }));
          return fit(a ** b);
        }
        case '<<':
        case '>>': {
          if (b < 0n) throw new ToolError(T('error.negShift', { pos: node.pos }));
          if (b > BigInt(MAX_BITS)) throw new ToolError(T('error.bigShift', { max: MAX_BITS }));
          return fit(node.op === '<<' ? a << b : a >> b);
        }
        case '&':
          return fit(a & b);
        case '|':
          return fit(a | b);
        default:
          return fit(a ^ b);
      }
    }
  }
}

// ---------- rendering helpers ----------

export function collectLiterals(node: Node, out: LiteralTok[] = []): LiteralTok[] {
  if (node.t === 'num') out.push(node.tok);
  else if (node.t === 'un') collectLiterals(node.arg, out);
  else {
    collectLiterals(node.l, out);
    collectLiterals(node.r, out);
  }
  return out;
}

/** The expression with every literal written in decimal, ready for "… = result". */
export function decimalForm(toks: Tok[]): string {
  let out = '';
  let prevValue = false;
  for (const tk of toks) {
    if (tk.kind === 'num') {
      out += tk.value.toString();
      prevValue = true;
    } else if (tk.kind === 'paren') {
      out += tk.text;
      prevValue = tk.text === ')';
    } else {
      out += prevValue ? ` ${tk.text} ` : tk.text;
      prevValue = false;
    }
  }
  return out;
}

/** a / b to 10 decimals (truncated, trailing zeros dropped): the exact quotient the integer one hides. */
export function exactQuotient(a: bigint, b: bigint): string {
  const neg = a < 0n !== b < 0n;
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const int = x / y;
  let rem = x % y;
  let frac = '';
  for (let i = 0; i < 10 && rem !== 0n; i++) {
    rem *= 10n;
    frac += (rem / y).toString();
    rem %= y;
  }
  frac = frac.replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}
