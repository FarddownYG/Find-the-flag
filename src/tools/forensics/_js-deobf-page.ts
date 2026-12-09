/**
 * A pasted page (HTML with its scripts) read for the sandbox: the inline scripts to run, in page
 * order; the scripts it loads from elsewhere (they cannot load in a network-less sandbox: their
 * code must be pasted in); and the page itself, without its scripts, for document.body and friends.
 * Reuses the HTML reader of the Web source analyzer.
 */
import { parseHtml } from './_web-source-html';

export interface PageRead {
  /** The inline scripts, joined in page order. */
  code: string;
  /** How many inline scripts were taken. */
  inline: number;
  /** src of every <script src> (not loaded). */
  external: string[];
  /** The page with its scripts removed. */
  html: string;
  /** The visible text of the page. */
  text: string;
  title: string;
}

/** Script types a browser runs (an empty type is JavaScript). */
const RUNNABLE = /^(?:|text\/javascript|application\/javascript|text\/ecmascript|module)$/;

/** Pasted text that is a page rather than a bare script. */
export function looksLikeHtml(text: string): boolean {
  const head = text.trimStart().slice(0, 2000);
  return (
    /^<(?:!doctype|html|head|body|script|meta|div|p|title)\b/i.test(head) && /<script\b/i.test(text)
  );
}

const decodeEntities = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

/**
 * The page without its markup, styles and comments. One linear pass with indexOf: an unclosed
 * `<style` or `<!--` ends the text there (a lazy regex would rescan to the end for each one).
 */
function stripTags(html: string): string {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt) + ' ';
    let end: number;
    if (html.startsWith('<!--', lt)) {
      const c = html.indexOf('-->', lt + 4);
      end = c < 0 ? -1 : c + 3;
    } else if (lower.startsWith('<style', lt)) {
      const c = lower.indexOf('</style', lt);
      end = c < 0 ? -1 : lower.indexOf('>', c) + 1;
    } else {
      const c = html.indexOf('>', lt);
      end = c < 0 ? -1 : c + 1;
    }
    if (end <= 0) break;
    i = end;
  }
  return out;
}

export function readPage(src: string): PageRead {
  const parsed = parseHtml(src);
  const parts: string[] = [];
  const external: string[] = [];
  const cuts: [number, number][] = [];
  for (const s of parsed.scripts) {
    const attr = (n: string) => s.tag.attrs.find((a) => a.name === n)?.value;
    const type = (attr('type') ?? '').trim().toLowerCase();
    const closeAt = src.indexOf('>', s.end);
    cuts.push([s.tag.start, closeAt < 0 ? src.length : closeAt + 1]);
    if (!RUNNABLE.test(type)) continue;
    const from = attr('src');
    if (from !== undefined) {
      external.push(from);
      continue;
    }
    const body = src.slice(s.start, s.end);
    if (body.trim()) parts.push(body);
  }
  let html = '';
  let at = 0;
  for (const [a, b] of cuts) {
    html += src.slice(at, a);
    at = b;
  }
  html += src.slice(at);
  const lower = html.toLowerCase();
  const titleAt = lower.indexOf('<title');
  const titleOpen = titleAt < 0 ? -1 : lower.indexOf('>', titleAt);
  const titleClose = titleOpen < 0 ? -1 : lower.indexOf('</title', titleOpen);
  const text = decodeEntities(stripTags(html).replace(/\s+/g, ' ').trim());
  return {
    code: parts.join('\n;\n'),
    inline: parts.length,
    external,
    html,
    text,
    title: titleClose < 0 ? '' : decodeEntities(html.slice(titleOpen + 1, titleClose).trim()),
  };
}
