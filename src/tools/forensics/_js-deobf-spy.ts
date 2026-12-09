/**
 * Targeted spying: rewrite a script so that the functions the person names report every call to
 * the sandbox (arguments, result) — or, in capture mode, report the arguments and do not run.
 *
 *   function Ox5f8(k, c) { BODY }
 *   →  function Ox5f8(k, c) {return __ftf_spy__("Ox5f8", this, arguments, function (k, c) { BODY
 *      });}
 *
 * The body moves into an inner function of the same parameters, in the same scope, so closures,
 * `this` and `arguments` behave as before. Recognised shapes: `function NAME(…) {`, and
 * `NAME = function (…) {` / `NAME: function (…) {` (var/let/const, property, object literal).
 * Generators, async functions and arrow functions are left alone (wrapping would change what they
 * return). Built on the tokenizer, so a name inside a string or a comment is never touched.
 * `*` spies every named function the rewrite can reach.
 */
import { lex, quoteJs, type Tok } from './_js-deobf-lex';

export interface SpySite {
  name: string;
  /** Offset of the function's body `{` in the original source. */
  at: number;
}

export interface SpyResult {
  code: string;
  sites: SpySite[];
  /** Names asked for that no function of a recognised shape has. */
  missing: string[];
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
export const SPY_ALL = '*';

/** The names in "a, b c" (identifiers and `*`), deduplicated. */
export function parseSpyNames(list: string): string[] {
  const out: string[] = [];
  for (const raw of list.split(/[\s,;]+/)) {
    const name = raw.trim();
    if ((IDENT.test(name) || name === SPY_ALL) && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Index (in `sig`) of the token closing the bracket opened at `open`, or -1. */
function closing(src: string, sig: Tok[], open: number): number {
  const o = src.slice(sig[open]!.start, sig[open]!.end);
  const c = o === '(' ? ')' : o === '{' ? '}' : ']';
  let depth = 0;
  for (let k = open; k < sig.length; k++) {
    const t = sig[k]!;
    if (t.kind !== 'punct') continue;
    const text = src.slice(t.start, t.end);
    if (text === o) depth++;
    else if (text === c && --depth === 0) return k;
  }
  return -1;
}

export function instrumentSpies(src: string, names: readonly string[]): SpyResult {
  const all = names.includes(SPY_ALL);
  const wanted = new Set(names.filter((n) => n !== SPY_ALL));
  const sig = lex(src).filter((t) => t.kind !== 'ws' && t.kind !== 'comment');
  const text = (k: number): string => {
    const t = sig[k];
    return t ? src.slice(t.start, t.end) : '';
  };
  const isWord = (k: number): boolean => sig[k]?.kind === 'word';
  const inserts: { pos: number; text: string }[] = [];
  const sites: SpySite[] = [];
  const found = new Set<string>();

  /** `function` at k: [optional name], `(`params`)` `{`. Instrument it as `name` if wanted. */
  const tryFunction = (k: number, outerName: string | null): void => {
    if (text(k - 1) === 'async') return;
    let p = k + 1;
    if (text(p) === '*') return;
    let inner: string | null = null;
    if (isWord(p)) {
      inner = text(p);
      p++;
    }
    if (text(p) !== '(') return;
    const name =
      outerName && wanted.has(outerName)
        ? outerName
        : inner && wanted.has(inner)
          ? inner
          : all
            ? (inner ?? outerName)
            : null;
    if (!name) return;
    const close = closing(src, sig, p);
    if (close < 0 || text(close + 1) !== '{') return;
    const bodyOpen = close + 1;
    const bodyClose = closing(src, sig, bodyOpen);
    if (bodyClose < 0) return;
    const params = src.slice(sig[p]!.end, sig[close]!.start);
    inserts.push({
      pos: sig[bodyOpen]!.end,
      text: `return __ftf_spy__(${quoteJs(name)}, this, arguments, function (${params}) {`,
    });
    inserts.push({ pos: sig[bodyClose]!.start, text: '\n});' });
    sites.push({ name, at: sig[bodyOpen]!.start });
    found.add(name);
  };

  for (let k = 0; k < sig.length; k++) {
    if (!isWord(k) || text(k) !== 'function') continue;
    // NAME = function / NAME: function gives the name; a named expression keeps its own.
    const before = text(k - 1);
    const outer = (before === '=' || before === ':') && isWord(k - 2) ? text(k - 2) : null;
    // `a ? b : function` and `case x: function` are not names.
    if (before === ':' && (text(k - 3) === '?' || text(k - 3) === 'case')) {
      tryFunction(k, null);
      continue;
    }
    tryFunction(k, outer);
  }

  inserts.sort((a, b) => b.pos - a.pos);
  let code = src;
  for (const ins of inserts) code = code.slice(0, ins.pos) + ins.text + code.slice(ins.pos);
  sites.sort((a, b) => a.at - b.at);
  return { code, sites, missing: [...wanted].filter((n) => !found.has(n)) };
}
