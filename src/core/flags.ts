/**
 * Flag spotting: every text the shell renders is scanned with these patterns,
 * and matches are highlighted + collected in the "flag candidates" strip.
 */

/** prefix{...} — covers flag{}, CTF{}, picoCTF{}, HTB{}, RM{}, FLAG{}... */
export const DEFAULT_FLAG_PATTERN = String.raw`[A-Za-z][A-Za-z0-9_\-]{1,24}\{[^{}\s]{2,200}\}`;

/** The default alternative is a named group, so findFlags knows when the user's pattern matched. */
const DEFAULT_GROUP = `(?<ftfdefault>${DEFAULT_FLAG_PATTERN})`;

export function buildFlagRegex(custom?: string): RegExp {
  const parts = [DEFAULT_GROUP];
  if (custom?.trim()) parts.unshift(`(?:${custom.trim()})`);
  try {
    return new RegExp(parts.join('|'), 'g');
  } catch {
    return new RegExp(DEFAULT_GROUP, 'g');
  }
}

export interface FlagSpan {
  start: number;
  end: number;
  value: string;
}

export function findFlags(text: string, re: RegExp, limit = 50): FlagSpan[] {
  const out: FlagSpan[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < limit) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    // A match of the user's own pattern is kept as it is; a default one loses glued characters.
    const byUser = m.groups !== undefined && m.groups.ftfdefault === undefined;
    const skip = byUser ? 0 : gluedPrefixLength(m[0]);
    out.push({ start: m.index + skip, end: m.index + m[0].length, value: m[0].slice(skip) });
  }
  return out;
}

export const KNOWN_PREFIX = /^(flag|ctf|[a-z0-9]*ctf|htb|thm|ftf|key|secret)\{/i;
/** Known prefixes that are also ordinary words in source code (`key{1,2}`). */
const WORD_PREFIX = /^(key|secret)\{/i;
const CODE_KEYWORD =
  /^(?:else|try|do|finally|return|struct|enum|union|class|interface|static|namespace)\{/;

/**
 * `prefix{...}` that reads as source code rather than a flag: a CSS rule (`nav{display:flex}`), a
 * literal (`int{"a":1}`, `Point{1,2}`), a block (`else{f()}`). Flag formats, and prefixes written
 * all in capitals (ENSIBS, SEKAI), are never code.
 */
export function looksLikeCode(value: string): boolean {
  if (KNOWN_PREFIX.test(value) && !WORD_PREFIX.test(value)) return false;
  const brace = value.indexOf('{');
  if (/^[A-Z][A-Z0-9_-]+$/.test(value.slice(0, brace))) return false;
  if (CODE_KEYWORD.test(value)) return true;
  const body = value.slice(brace + 1, -1);
  return (
    /^[\w-]+:./.test(body) || // property:value
    /[;=]|\w\([^)]*\)/.test(body) || // statements, assignments, calls
    /^["'`]/.test(body) ||
    /^[a-z]\w*(?:\.[a-z]\w*)+$/i.test(body) || // a member (uint64{p.count})
    /^[a-z0-9.*]{1,12}(?:,[a-z0-9.*]{1,12})+$/i.test(body) // a list
  );
}

/**
 * How much a flag-shaped token found somewhere proves. The shape alone is weak: `synt{...}` is a
 * flag still under ROT13 and random bytes give `mhx{7mNG}` now and then. Only a known flag format
 * (or the user's own pattern) is decisive.
 */
export function flagConfidence(value: string): 'confirmed' | 'probable' | 'candidate' {
  if (looksLikeCode(value)) return 'candidate';
  if (KNOWN_PREFIX.test(value)) return 'confirmed';
  return /[0-9_]|[a-z][A-Z]/.test(value.slice(value.indexOf('{'))) ? 'probable' : 'candidate';
}

/**
 * Characters glued in front of a "flag{" prefix ("Fflag{…}" when a random printable byte
 * precedes the flag in a binary): their count, or 0. Only "flag" is trimmed: "monkey{…}" or
 * "picoCTF{…}" are formats of their own.
 */
export function gluedPrefixLength(value: string): number {
  if (KNOWN_PREFIX.test(value)) return 0;
  const brace = value.indexOf('{');
  const m = brace > 0 ? /flag$/i.exec(value.slice(0, brace)) : null;
  return m ? m.index : 0;
}

/** Known-format matches kept from one text. */
const MAX_STRONG = 500;

/**
 * Which candidates deserve the highlight. Brute-force outputs contain dozens of
 * prefix{...} lookalikes, so: known prefixes (or the user's own pattern) win; otherwise
 * generic matches that do not read as source code are kept only when there are few of them.
 */
export function selectFlags(text: string, re: RegExp, custom?: string): Set<string> {
  let customRe: RegExp | null;
  try {
    customRe = custom?.trim() ? new RegExp(`^(?:${custom.trim()})$`) : null;
  } catch {
    customRe = null;
  }
  const strong = new Set<string>();
  const generic = new Set<string>();
  // Every match is looked at: a flag can sit after hundreds of CSS rules.
  for (const { value, start } of findFlags(text, re, Infinity)) {
    if (customRe?.test(value) || (KNOWN_PREFIX.test(value) && !looksLikeCode(value))) {
      strong.add(value);
      if (strong.size >= MAX_STRONG) break;
    } else if (generic.size <= 3 && text[start - 1] !== '\\' && !looksLikeCode(value)) {
      generic.add(value); // "\\textbf{word}" is LaTeX
    }
  }
  if (strong.size) return strong;
  return generic.size <= 3 ? generic : new Set();
}
