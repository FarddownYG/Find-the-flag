/**
 * Text detector for the analysis socle: when the bytes are text, try to recover a flag through the
 * encoding layers (auto-decode's beam search), through a small-vocabulary word cipher (the
 * symbol-words core), and say which classical cipher the statistics point to (cipher-identify).
 *
 * Confidence rule: 'confirmed' only for a recovered flag (a prefix{...} that appears after at least
 * one decoding step), never for a statistic and never because the text is clean. A word cipher whose
 * best reading is only readable is a 'candidate'; a cipher family is 'probable' for a strong score
 * and a 'candidate' otherwise. Plain prose yields nothing. Pure and deterministic: bytes in,
 * findings out.
 */
import { buildFlagRegex, flagConfidence, selectFlags } from './flags';
import { analyse as cipherStats } from '../tools/crypto/_cipher-identify-stats';
import { rankFamilies, type Family } from '../tools/crypto/_cipher-identify-rank';
import {
  baseInfo,
  blendScore,
  decodeBytes,
  latin1,
  orderingMap,
  printScore,
  solve,
  tokenize,
  type Reading,
} from '../tools/crypto/_symbol-words';
import { analyse as textInfo } from '../tools/encoding/_decoders';
import { autoDecode, recipeName, type Candidate } from '../tools/encoding/auto-decode';
import { decodeHolloway, hollowayReadable } from '../tools/stego/_holloway';
import { decodeAll } from '../tools/stego/_zerowidth';
import { decodeWhitespace } from '../tools/stego/whitespace';
import { utf8Encode } from '../lib/bytes';
import type { Finding } from './analyze';

/** The project's own flag prefix, handed to the beam search so that it scores FTF{...} as a flag. */
const OWN_PREFIX = 'FTF';
/** Symbol-words only looks at texts this long (the tool itself cuts at the same size). */
const MAX_WORDS_TEXT = 20_000;
/** A word cipher needs each symbol to repeat: at least this many tokens per distinct token. */
const MIN_REPEAT = 4;
/** Fewest tokens worth reading as a bit-stream. */
const MIN_TOKENS = 16;
/** Cipher families below this score are noise; from STRONG up the statistics are decisive enough. */
const FAMILY_MIN = 60;
const FAMILY_STRONG = 85;
/** Families that say nothing about a hidden message. */
const IGNORED_FAMILIES = new Set<Family['id']>(['plain', 'flat']);

const flagRe = buildFlagRegex();

/** The flag of a text (a known format first), or null. */
function flagIn(text: string): string | null {
  const [first] = selectFlags(text, flagRe);
  return first ?? null;
}

const decoded = (flag: string, detail: string): Finding => ({
  kind: 'decoded',
  confidence: flagConfidence(flag),
  title: flag,
  detail,
  flag,
});

const isConfirmed = (f: Finding): boolean => f.confidence === 'confirmed';

/** A flag recovered by the encoding chain: the flag, and the steps that led to it. */
function chainFlag(bytes: Uint8Array): { flag: string; recipe: string } | null {
  const result = autoDecode(bytes, { flagPrefix: OWN_PREFIX });
  let other: { flag: string; recipe: string } | null = null;
  for (const c of result.ranked as Candidate[]) {
    // The input as it is does not count: nothing was decoded.
    if (c.recipe.length === 0 || !c.textLike || c.text === null) continue;
    const flag = flagIn(c.text);
    if (!flag) continue;
    const hit = { flag, recipe: recipeName(c) };
    // A known format wins over a mere flag shape met earlier (the flag still under ROT13...).
    if (flagConfidence(flag) === 'confirmed') return hit;
    if (flagConfidence(flag) === 'probable') other ??= hit;
  }
  return other;
}

/** Encoded tokens looked at inside a bigger text, and how long one may be. */
const MAX_TOKENS = 40;
const MAX_TOKEN = 20_000;
const MAX_TOKEN_BYTES = 60_000;

/**
 * A flag encoded in one token of an ordinary text: a Base64 value in JSON, a comment in a page, a
 * JWT part, a URL parameter. The chain only decodes a text as a whole, so each token goes through
 * it alone. Only a known flag format counts: short tokens decode to anything.
 */
function tokenFinding(text: string): Finding[] {
  const tokens = new Set(
    (text.match(/[A-Za-z0-9+/_%-]{12,}={0,2}/g) ?? []).filter(
      (t) =>
        t.length <= MAX_TOKEN && t.length < text.length && !/^[A-Za-z]+(?:[_-][A-Za-z]+)*$/.test(t),
    ),
  );
  let budget = MAX_TOKEN_BYTES;
  for (const token of [...tokens].slice(0, MAX_TOKENS)) {
    budget -= token.length;
    if (budget < 0) break;
    const chain = chainFlag(utf8Encode(token));
    if (chain && flagConfidence(chain.flag) === 'confirmed')
      return [decoded(chain.flag, `${token.slice(0, 24)}… → ${chain.recipe}`)];
  }
  return [];
}

interface Reading2 {
  label: string;
  bytes: Uint8Array;
}

/** The symbol-words readings of a text made of a few repeated words, or [] when it is not one. */
function wordReadings(text: string): Reading2[] {
  const vocab = tokenize(text.length > MAX_WORDS_TEXT ? text.slice(0, MAX_WORDS_TEXT) : text, {
    keepPunctuation: true,
  });
  const n = vocab.distinct.length;
  const info = baseInfo(n);
  if (info.bits === null || n < 2) return [];
  if (vocab.tokens.length < MIN_TOKENS || vocab.tokens.length < n * MIN_REPEAT) return [];
  const bits = info.bits;
  const idOf = new Map(vocab.distinct.map((t, i) => [t, i]));
  const tokenIds = vocab.tokens.map((t) => idOf.get(t)!);

  const readings: Reading2[] = [];
  const orders: Reading[] = ['cipher', 'alpha', 'frequency'];
  for (const name of orders) {
    const value = orderingMap(vocab, name);
    readings.push({ label: name, bytes: decodeBytes(tokenIds, value, bits) });
  }
  const best = readings.reduce((a, b) => (blendScore(b.bytes) > blendScore(a.bytes) ? b : a));
  // The search runs when no quick ordering reads (the tool's own rule), with the tool's seed.
  if (printScore(best.bytes) <= 0.7) {
    const r = solve({
      bits,
      tokenIds,
      nDistinct: n,
      seed: 0x5eed,
      restarts: n <= 20 ? 40 : 24,
    });
    readings.push({ label: 'search', bytes: r.bytes });
  }
  return readings;
}

function wordFindings(text: string): Finding[] {
  const readings = wordReadings(text);
  for (const r of readings) {
    const flag = flagIn(latin1(r.bytes));
    if (flag) {
      return [decoded(flag, `symbol-words (${r.label})`)];
    }
  }
  // No flag: a readable stream is only a hint (a random mapping often reads by chance on short text).
  const readable = readings.find((r) => r.bytes.length >= 16 && printScore(r.bytes) > 0.95);
  return readable
    ? [
        {
          kind: 'symbol-words',
          confidence: 'candidate',
          title: 'symbol-words',
          detail: `${readable.label}: ${latin1(readable.bytes)
            .slice(0, 40)
            .replace(/[^\x20-\x7e]/g, '.')}`,
        },
      ]
    : [];
}

/** A short description of a Holloway carrier count, for the finding detail. */
function hollowayDetail(d: { homoglyphs: number; specialSpaces: number }): string {
  return `holloway homoglyph stego (${d.homoglyphs} homoglyphs, ${d.specialSpaces} special spaces)`;
}

/**
 * The Holloway homoglyph scheme: lookalike letters and special spaces carry bits read six at a time.
 * A recovered flag — directly, or by decoding the recovered message one layer further (its charset
 * is lowercase, so a hidden flag is typically carried as hex or another base) — is confirmed; a
 * recovered readable sentence is probable.
 */
function hollowayFindings(text: string): Finding[] {
  const d = decodeHolloway(text);
  if (!d) return [];
  const message = d.message.replace(/\s+$/, '');
  if (message.length < 2) return [];
  const detail = hollowayDetail(d);

  const direct = flagIn(message);
  if (direct) return [decoded(direct, detail)];

  const chain = chainFlag(utf8Encode(message));
  if (chain) return [decoded(chain.flag, `${detail} → ${chain.recipe}`)];

  // A readable sentence, or a clean decode (no replacement chars) over enough deliberate carriers,
  // is a hidden message worth surfacing — even when it is a token like `ftf_homoglyph_1` rather
  // than prose. Coincidental homoglyphs (a stray Greek letter) give too few carriers to pass.
  const clean = !message.includes('�');
  // Russian or Greek prose is full of the letters the scheme uses. In a carrier every such letter
  // is a lookalike; in real prose most are letters with no Latin twin.
  const foreign = text.match(/[\p{Script=Cyrillic}\p{Script=Greek}]/gu)?.length ?? 0;
  if (foreign > d.homoglyphs) return [];
  if (hollowayReadable(message) || (clean && message.length >= 3 && d.homoglyphs >= 6))
    return [
      {
        kind: 'stego-unicode',
        confidence: 'probable',
        title: message.slice(0, 60),
        detail,
      },
    ];
  return [];
}

/** Directional override / embedding / isolate controls — the Trojan-Source reordering set. */
const BIDI_TEST = /[‪-‮⁦-⁩]/;
const BIDI_ALL = /[‪-‮⁦-⁩]/g;

/**
 * Bidi / Trojan Source: explicit directional controls (RLO, LRO, isolates...) reverse how a run is
 * *displayed* while the bytes stay in logical order, so a secret reads one way on screen and another
 * in the file. These controls never occur in ordinary left-to-right text, so their mere presence is
 * the anomaly; we surface the control-stripped logical reading (a recovered flag confirmed, the
 * cleaned text otherwise probable) so the pipeline reveals what the eye was tricked out of.
 */
function bidiFindings(text: string): Finding[] {
  if (!BIDI_TEST.test(text)) return [];
  const logical = text.replace(BIDI_ALL, '');
  const flag = flagIn(logical);
  if (flag) return [decoded(flag, 'bidi (Trojan Source)')];
  const reading = logical.replace(/\s+/g, ' ').trim();
  if (reading.length < 2) return [];
  return [
    {
      kind: 'stego-bidi',
      confidence: 'probable',
      title: 'bidi override (Trojan Source)',
      detail: `directional controls stripped → ${reading.slice(0, 300)}`,
    },
  ];
}

/** Families told from the letters alone, which another language or source code also explains. */
const STATISTICAL_FAMILIES = new Set<Family['id']>(['transposition', 'substitution', 'vigenere']);

/**
 * Words one could pronounce: Latin, Spanish, SQL or C read as "not English", but their vowels are
 * where a language puts them. Shuffled or substituted letters give runs of four consonants all the
 * time (one letter in seven starts one in a transposed text, one in a hundred in real words).
 */
function pronounceable(text: string): boolean {
  const words = text.match(/\p{L}+/gu) ?? [];
  const letters = words.reduce((n, w) => n + w.length, 0);
  if (words.length < 5 || letters / words.length > 12) return false;
  const runs = text.match(/[bcdfghjklmnpqrstvwxz]{4,}/gi)?.length ?? 0;
  return runs <= letters * 0.02;
}

function cipherFinding(text: string): Finding[] {
  const family = rankFamilies(cipherStats(text)).find(
    (f) => !IGNORED_FAMILIES.has(f.id) && f.score >= FAMILY_MIN,
  );
  if (!family || (STATISTICAL_FAMILIES.has(family.id) && pronounceable(text))) return [];
  return [
    {
      kind: 'cipher-hint',
      confidence: family.score >= FAMILY_STRONG ? 'probable' : 'candidate',
      title: family.id,
      detail: `score ${Math.round(family.score)}/100`,
    },
  ];
}

/** `name` is accepted for symmetry with the other detectors; the text itself is what is read. */
export async function detectText(bytes: Uint8Array, name?: string): Promise<Finding[]> {
  void name;
  const info = textInfo(bytes);
  if (!info.textLike || info.text === null) return [];
  const text = info.text;

  const chain = chainFlag(bytes);
  if (chain && flagConfidence(chain.flag) === 'confirmed')
    return [decoded(chain.flag, chain.recipe)];
  const token = tokenFinding(text);
  if (token.length) return token;
  const weak = chain ? [decoded(chain.flag, chain.recipe)] : [];

  const bidi = bidiFindings(text);
  if (bidi.some(isConfirmed)) return bidi;
  const holloway = hollowayFindings(text);
  if (holloway.some(isConfirmed)) return [...holloway, ...bidi];
  const hidden = hiddenChannelFindings(text);
  if (hidden.some(isConfirmed)) return [...hidden, ...holloway, ...bidi];

  const findings = wordFindings(text);
  if (findings.some(isConfirmed)) return [...findings, ...holloway, ...hidden, ...bidi];
  if (findings.length === 0) findings.push(...cipherFinding(text));
  findings.push(...weak, ...holloway, ...hidden, ...bidi);
  return findings;
}

/**
 * Ordinary documents have trailing blanks and double spaces (a hexdump's columns), and some
 * reading of them is always printable. Without a flag, a whitespace reading must be this long and
 * be made of letters, digits and spaces. Zero-width characters are deliberate: no such bar.
 */
const WHITESPACE_MIN: Record<string, number> = { snow: 4, trailing: 4, lines: 8, gaps: 8 };
const wordy = (cps: string[], min: number): boolean =>
  cps.length >= min && cps.filter((ch) => /[\p{L}\p{N} _]/u.test(ch)).length >= cps.length * 0.8;

/**
 * Invisible and whitespace channels: zero-width / Unicode-tag / variation-selector schemes (the
 * zero-width tool's decodeAll) and SNOW-style trailing whitespace (decodeWhitespace). Each decoder
 * already scores its reading; we surface a strong, textual reading as a hidden message — a flag
 * confirmed, otherwise probable — so the auto pipeline finds what the manual tools would.
 */
function hiddenChannelFindings(text: string): Finding[] {
  const readings = [...decodeAll(text), ...decodeWhitespace(text)]
    .filter((c) => c.score >= 35 && c.text.length > 0)
    .sort((a, b) => b.score - a.score);
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const c of readings) {
    const msg = c.text.replace(/\s+$/, '');
    const cps = [...msg];
    if (cps.length < 2 || seen.has(msg)) continue;
    seen.add(msg);
    const flag = flagIn(c.text) ?? chainFlag(c.bytes)?.flag;
    if (flag) {
      out.push(decoded(flag, c.scheme));
    } else {
      // Unicode-aware readability: mostly printable code points (accents included), no replacement.
      const ok =
        cps.filter((ch) => ch >= ' ' && ch !== '�').length >= cps.length * 0.9 &&
        !(c.id in WHITESPACE_MIN && !wordy(cps, WHITESPACE_MIN[c.id]!));
      if (ok)
        out.push({
          kind: 'stego-unicode',
          confidence: 'probable',
          title: msg.slice(0, 48),
          detail: `${c.scheme}: ${msg.slice(0, 300)}`,
        });
    }
    if (out.length >= 4) break;
  }
  return out;
}
