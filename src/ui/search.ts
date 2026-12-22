import { TOOLS } from '../core/registry';
import type { AnyTool } from '../core/types';
import { toolDescription, toolName } from '../i18n/tool-text';
import { placeOf, SECTIONS } from './taxonomy';

/**
 * Sidebar search. Words are compared lowercase, without the accents of Latin letters ("décimal"
 * finds "decimal" and the other way round), and "base 8", "base-8" and "base8" are one word.
 */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/(\p{Script=Latin})[̀-ͯ]+/gu, '$1')
    .normalize('NFC')
    .replace(/\bbase[\s_-]*(\d+)/g, 'base$1');
}

const BASE_WORD = /^base(\d+)$/;

/**
 * Does `text` mention base N exactly? "base8" is in "base 8" and "Base8 / Octal" but not in
 * "Base85", and "base10" is not in "Base100": a digit after "base" is the whole number.
 */
const mentionsBase = (text: string, n: string): boolean =>
  new RegExp(`(?:^|[^a-z0-9])base${n}(?![0-9])`).test(text);

/** Rank a tool for one word: exact names/aliases first, then prefixes, then any mention. */
export function matchScore(tool: AnyTool, word: string): number {
  const w = normalize(word);
  // Both the English name and the translated one match, so aliases keep working in any language.
  const names = [tool.name, toolName(tool)].map(normalize);
  const tags = (tool.tags ?? []).map(normalize);
  const desc = normalize(`${tool.description} ${toolDescription(tool)}`);
  if (tool.id === w || names.includes(w) || tags.includes(w)) return 100;

  const base = BASE_WORD.exec(w)?.[1];
  if (base !== undefined) {
    // No prefix match here: "base8" must not bring up Base85, nor "base1" Base100.
    if (names.some((n) => mentionsBase(n, base))) return 60;
    if (tags.some((x) => mentionsBase(x, base))) return 50;
    return mentionsBase(desc, base) ? 20 : 0;
  }

  if (names.some((n) => n.startsWith(w)) || tool.id.startsWith(w)) return 80;
  if (tags.some((x) => x.startsWith(w))) return 70;
  if (names.some((n) => n.includes(w))) return 60;
  if (tags.some((x) => x.includes(w))) return 50;
  if (desc.includes(w)) return 20;
  // Everyday words of the tool's group, then of its section ("craquer", "photo", "capture"):
  // below every word of the tool itself, so they widen a search without reordering it.
  const place = placeOf(tool.id);
  if (place?.group.keys.includes(w)) return 15;
  if (place?.section.keys.includes(w)) return 10;
  return 0;
}

/**
 * Small words of a sentence ("je veux craquer un zip", "how to read a pcap"): dropped from a
 * query that has other words, so a question finds tools the way its keywords would.
 */
const STOP = new Set(
  (
    'je j veux voudrais aimerais cherche comment faire un une le la les l des de du d au aux ' +
    'mon ma mes ce cette avec sans dans sur pour par et ou est en qui que quoi a lire trouver ' +
    'i want to how do the an of in on for with my this that is it and or from'
  ).split(' '),
);

/** The words of a query that count: all of them, minus the small ones when others remain. */
export function queryWords(q: string): string[] {
  return parseQuery(q).words;
}

/** The words that count, and whether the query reads as a sentence (it had small words). */
function parseQuery(q: string): { words: string[]; sentence: boolean } {
  const words = normalize(q)
    .replace(/\bmots? de passe\b/g, 'password')
    .split(/[\s,;:!?'’]+/)
    .filter(Boolean);
  const kept = words.filter((w) => !STOP.has(w));
  return kept.length
    ? { words: kept, sentence: kept.length < words.length }
    : { words, sentence: false };
}

/** Single letters changed, added, dropped or swapped between two words, counted up to `max` + 1. */
function typos(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, before[j - 2]! + 1);
      }
      next.push(d);
    }
    before = row;
    row = next;
  }
  return Math.min(row[b.length]!, max + 1);
}

const digits = (s: string): string => s.replace(/\D+/g, '');

/** The words of tool names, aliases and everyday keys closest to a misspelt one ("morce" → "morse"). */
function corrections(word: string, tools: readonly AnyTool[]): string[] {
  if (word.length < 4) return [];
  let best: string[] = [];
  let distance = word.length >= 9 ? 3 : 2; // one typo, two in a long word
  const sources = [
    ...tools.flatMap((t) => [t.name, toolName(t), ...(t.tags ?? [])]),
    ...SECTIONS.flatMap((s) => [...s.keys, ...s.groups.flatMap((g) => g.keys)]),
  ];
  for (const candidate of new Set(
    sources.flatMap((s) => normalize(s).split(/[^\p{L}\p{M}\p{N}]+/u)),
  )) {
    // A number is never a typo: "base6" is not base36, "md6" is not md5.
    if (candidate.length < 4 || digits(candidate) !== digits(word)) continue;
    const d = typos(word, candidate, distance - 1);
    if (d < distance) [best, distance] = [[candidate], d];
    else if (d === distance && best.length) best.push(candidate);
  }
  return best;
}

/**
 * The tools matching every word of the query, best first (all of them for an empty query). In a
 * sentence ("lire une capture pcap"), a word no tool knows ("lire") is left out rather than
 * emptying the list, as long as another word matches; a list of keywords must match them all.
 * When nothing matches, the words no tool knows are read as typos of the closest word that is.
 */
export function search(q: string, tools: readonly AnyTool[] = TOOLS): AnyTool[] {
  const { words, sentence } = parseQuery(q);
  if (!words.length) return [...tools];
  const found = matchAll(
    words.map((w) => [w]),
    sentence,
    tools,
  );
  if (found.length) return found;
  const fixed = words.map((w) =>
    tools.some((t) => matchScore(t, w) > 0) ? [w] : corrections(w, tools),
  );
  return matchAll(fixed, sentence, tools);
}

/** `all`: for each word of the query, the spellings that count as it. */
function matchAll(all: string[][], sentence: boolean, tools: readonly AnyTool[]): AnyTool[] {
  const table = tools.map((t) =>
    all.map((words) => Math.max(0, ...words.map((w) => matchScore(t, w)))),
  );
  const known = all.map((_, j) => table.some((row) => row[j]! > 0));
  const keep = sentence && known.some(Boolean) ? known : all.map(() => true);
  return tools
    .map((t, i) => {
      const scores = table[i]!.filter((_, j) => keep[j]);
      return { t, i, score: Math.min(...scores) && scores.reduce((a, b) => a + b, 0) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((r) => r.t);
}
