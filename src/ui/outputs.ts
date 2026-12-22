import { encode as encodePng } from 'fast-png';
import { findFlags } from '../core/flags';
import type { RawInput } from '../core/prepare';
import { TOOLS } from '../core/registry';
import type { Category, Output, RgbaImage, ToolResult } from '../core/types';
import { formatSize, looksLikeText, toHex, utf8Decode } from '../lib/bytes';
import { clear, copyText, downloadBytes, h, type Child } from './dom';
import { t } from '../i18n';
import { categoryName, toolName } from '../i18n/tool-text';
import { flagSettings } from './settings';
import { mapBlock } from './map';
import { sandboxBlock } from './xss-sandbox';
import { renderAnalysis } from './analysis-view';
import { renderGallery } from './gallery';

export interface OutputContext {
  /** Open another tool with this data as its input (and, when given, these option values). */
  pipe: (toolId: string, raw: RawInput, options?: Record<string, unknown>) => void;
  /** Flag candidates worth highlighting in this result (see selectFlags). */
  highlight: Set<string>;
  /** Merge option values and re-run the tool (actions and reorder blocks). */
  setOptions?: (values: Record<string, unknown>) => void;
}

const TEXT_LIMIT = 200_000;
const ROW_LIMIT = 500;

/** Text with flag candidates wrapped in <mark>. */
export function flagged(text: string, ctx?: OutputContext): Child[] {
  const spans = findFlags(text, flagSettings.regex).filter(
    (s) => !ctx || ctx.highlight.has(s.value),
  );
  if (!spans.length) return [text];
  const out: Child[] = [];
  let at = 0;
  for (const s of spans) {
    out.push(text.slice(at, s.start), h('mark', { class: 'flag-mark' }, s.value));
    at = s.end;
  }
  out.push(text.slice(at));
  return out;
}

type ToolFilter = (tool: (typeof TOOLS)[number]) => boolean;
/** By default results go to tools that read text or bytes; audio tools need a sound. */
const notAudio: ToolFilter = (tool) => tool.input !== 'audio';

function pipeSelect(
  raw: () => RawInput,
  ctx: OutputContext,
  accepts: ToolFilter = notAudio,
): HTMLSelectElement {
  const sel = h(
    'select',
    {
      class: 'pipe',
      'aria-label': t('ui.out.sendToLabel'),
      onchange: () => {
        if (sel.value) ctx.pipe(sel.value, raw());
        sel.value = '';
      },
    },
    h('option', { value: '' }, t('ui.out.sendTo')),
    ...groupTools(accepts).map(([cat, tools]) =>
      h(
        'optgroup',
        { label: categoryName(cat) },
        ...tools.map((x) => h('option', { value: x.id }, toolName(x))),
      ),
    ),
  );
  return sel;
}

function groupTools(accepts: ToolFilter) {
  const groups = new Map<Category, (typeof TOOLS)[number][]>();
  for (const tool of TOOLS) {
    if (!accepts(tool)) continue;
    const list = groups.get(tool.category) ?? [];
    list.push(tool);
    groups.set(tool.category, list);
  }
  return [...groups.entries()];
}

function header(label: string | undefined, meta: Child, actions: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'out-head' },
    h('span', { class: 'out-label' }, label ?? t('ui.tool.output')),
    meta ? h('span', { class: 'out-meta' }, meta) : null,
    h('span', { class: 'out-actions' }, ...actions),
  );
}

function button(
  label: string,
  onclick: (ev: MouseEvent) => void,
  cls = 'btn-ghost',
): HTMLButtonElement {
  return h('button', { type: 'button', class: `btn ${cls}`, onclick }, label);
}

function textBlock(o: Extract<Output, { type: 'text' }>, ctx: OutputContext): HTMLElement {
  const pre = h('pre', { class: 'out-pre' });
  const fill = (all: boolean) => {
    clear(pre);
    const shown = all ? o.value : o.value.slice(0, TEXT_LIMIT);
    pre.append(...(flagged(shown, ctx) as (string | Node)[]));
    if (!all && o.value.length > TEXT_LIMIT) {
      pre.append(
        h(
          'button',
          { type: 'button', class: 'btn btn-ghost more', onclick: () => fill(true) },
          t('ui.out.showAllChars', { count: o.value.length }),
        ),
      );
    }
  };
  fill(false);
  const copy: HTMLButtonElement = button(t('ui.out.copy'), () => copyText(o.value, copy));
  return h(
    'section',
    { class: 'out out-text' },
    header(o.label, t('ui.input.chars', { count: o.value.length }), [
      copy,
      pipeSelect(() => ({ text: o.value }), ctx),
    ]),
    pre,
  );
}

const HEXB = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function hexView(bytes: Uint8Array, rowsPerPage = 64): HTMLElement {
  const width = 16;
  const pageSize = rowsPerPage * width;
  const pages = Math.max(1, Math.ceil(bytes.length / pageSize));
  let page = 0;
  const pre = h('pre', { class: 'hex' });
  const pos = h('span', { class: 'hex-pos' });
  const render = () => {
    clear(pre);
    const start = page * pageSize;
    const end = Math.min(bytes.length, start + pageSize);
    const offW = Math.max(8, bytes.length.toString(16).length);
    for (let row = start; row < end; row += width) {
      const hexParts: string[] = [];
      let ascii = '';
      for (let i = 0; i < width; i++) {
        const b = bytes[row + i];
        if (b === undefined) {
          hexParts.push('  ');
          continue;
        }
        hexParts.push(HEXB[b]!);
        ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '·';
      }
      const hex = hexParts.slice(0, 8).join(' ') + '  ' + hexParts.slice(8).join(' ');
      pre.append(
        h('span', { class: 'hex-off' }, row.toString(16).padStart(offW, '0')),
        '  ',
        hex,
        '  ',
        h('span', { class: 'hex-ascii' }, ascii),
        '\n',
      );
    }
    pos.textContent = pages > 1 ? t('ui.hex.page', { page: page + 1, pages }) : '';
  };
  render();
  const nav =
    pages > 1
      ? h(
          'div',
          { class: 'hex-nav' },
          button(t('ui.hex.prev'), () => {
            page = Math.max(0, page - 1);
            render();
          }),
          pos,
          button(t('ui.hex.next'), () => {
            page = Math.min(pages - 1, page + 1);
            render();
          }),
          h('input', {
            type: 'text',
            class: 'hex-goto',
            placeholder: '0x…',
            'aria-label': t('ui.hex.gotoLabel'),
            onkeydown: (ev: KeyboardEvent) => {
              if (ev.key !== 'Enter') return;
              const v = (ev.target as HTMLInputElement).value.trim();
              const off = v.startsWith('0x') ? parseInt(v, 16) : parseInt(v, 10);
              if (Number.isFinite(off)) {
                page = Math.min(pages - 1, Math.max(0, Math.floor(off / pageSize)));
                render();
              }
            },
          }),
        )
      : null;
  return h('div', { class: 'hex-wrap' }, nav, pre);
}

function bytesBlock(o: Extract<Output, { type: 'bytes' }>, ctx: OutputContext): HTMLElement {
  const textual = looksLikeText(o.value);
  const body = h('div', { class: 'out-body' });
  let mode: 'text' | 'hex' = textual ? 'text' : 'hex';
  const tabs = h('span', { class: 'seg seg-sm', role: 'group', 'aria-label': t('ui.out.viewAs') });
  const show = (all = false) => {
    clear(body);
    if (mode === 'text') {
      const s = utf8Decode(all ? o.value : o.value.subarray(0, TEXT_LIMIT));
      const pre = h('pre', { class: 'out-pre' }, ...(flagged(s, ctx) as Child[]));
      if (!all && o.value.length > TEXT_LIMIT) {
        pre.append(
          h(
            'button',
            { type: 'button', class: 'btn btn-ghost more', onclick: () => show(true) },
            t('ui.out.showAllChars', { count: utf8Decode(o.value).length }),
          ),
        );
      }
      body.append(pre);
    } else body.append(hexView(o.value));
    for (const b of tabs.querySelectorAll('button'))
      b.setAttribute('aria-pressed', String(b.dataset.v === mode));
  };
  for (const v of ['text', 'hex'] as const) {
    tabs.append(
      h(
        'button',
        { type: 'button', 'data-v': v, onclick: () => ((mode = v), show()) },
        t(v === 'text' ? 'ui.recipe.viewText' : 'ui.recipe.viewHex'),
      ),
    );
  }
  show();
  const copy: HTMLButtonElement = button(t('ui.out.copy'), () =>
    // What is on screen: decoding binary as text would copy replacement characters instead.
    copyText(mode === 'hex' ? toHex(o.value, ' ') : utf8Decode(o.value), copy),
  );
  return h(
    'section',
    { class: 'out out-bytes' },
    header(o.label, formatSize(o.value.length), [
      tabs,
      copy,
      button(t('ui.out.download'), () => downloadBytes(o.value, o.filename ?? 'output.bin')),
      pipeSelect(() => ({ bytes: o.value, name: o.filename }), ctx),
    ]),
    body,
  );
}

/** Long tables and lists get a filter box (metadata dumps, strings, packet lists...). */
const FILTER_MIN_ROWS = 12;

function filterBox(onInput: (q: string) => void): HTMLInputElement {
  return h('input', {
    type: 'search',
    class: 'out-filter',
    placeholder: t('ui.out.filter'),
    'aria-label': t('ui.out.filterLabel'),
    spellcheck: false,
    oninput: (e: Event) => onInput((e.target as HTMLInputElement).value.trim().toLowerCase()),
  });
}

const LONG_TOKEN = /\S{25,}/;
const SHORT_CELL = 24;
/** A column with at least 2 and at most this many distinct values gets a dropdown filter. */
const ENUM_MAX = 12;

/** One body cell, with its short/long wrapping class and flag highlighting. */
function td(c: string | number, ctx: OutputContext): HTMLElement {
  const text = String(c);
  // Short values (offsets, dates, sizes) stay on one line and only long tokens (hashes, base64,
  // URLs) break mid-word; a table wider than the pane scrolls instead.
  const cls = text.length <= SHORT_CELL ? 'td-short' : LONG_TOKEN.test(text) ? 'td-long' : null;
  return h('td', cls ? { class: cls } : null, ...flagged(text, ctx));
}

/** Compare two cells: numeric when both parse as numbers (sizes, counts), else natural order. */
function cellCmp(a: string | number, b: string | number): number {
  const sa = String(a).trim();
  const sb = String(b).trim();
  const na = Number(sa.replace(/[, ]/g, ''));
  const nb = Number(sb.replace(/[, ]/g, ''));
  if (sa !== '' && sb !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

function tableBlock(o: Extract<Output, { type: 'table' }>, ctx: OutputContext): HTMLElement {
  const tbody = h('tbody');
  const hl = new Set(o.highlight ?? []);
  const meta = h('span', null, t('ui.out.rows', { count: o.rows.length }));
  const big = o.rows.length >= FILTER_MIN_ROWS;

  // Filter and sort state.
  let query = '';
  let rx: RegExp | null = null;
  const colPick: string[] = o.columns.map(() => ''); // per-column exact value, '' = any
  let sortCol = -1;
  let sortDir: 1 | -1 = 1;

  // Distinct values per column: a small set (an enum like method / encryption / status) earns a
  // dropdown that filters to exactly that value — "only stored", "only attackable", and so on.
  const distinct = o.columns.map((_, c) => {
    const vals = new Set<string>();
    for (const r of o.rows) vals.add(String(r[c] ?? ''));
    return vals;
  });
  const isEnum = (c: number) =>
    distinct[c]!.size >= 2 && distinct[c]!.size <= ENUM_MAX && distinct[c]!.size < o.rows.length;

  const matches = (r: (string | number)[]) => {
    if (!query && !rx) return true;
    const joined = r.map((c) => String(c)).join(' ');
    return rx ? rx.test(joined) : joined.toLowerCase().includes(query);
  };
  const view = () => {
    let rows = o.rows
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => matches(r))
      .filter(({ r }) => colPick.every((f, c) => !f || String(r[c] ?? '') === f));
    if (sortCol >= 0) {
      rows = rows.slice().sort((a, b) => cellCmp(a.r[sortCol]!, b.r[sortCol]!) * sortDir);
    }
    return rows;
  };

  const ths: HTMLElement[] = [];
  const fill = (n: number) => {
    clear(tbody);
    const rows = view();
    meta.textContent =
      rows.length === o.rows.length
        ? t('ui.out.rows', { count: o.rows.length })
        : t('ui.out.rowsOf', { shown: rows.length, count: o.rows.length });
    for (const { r, i } of rows.slice(0, n)) {
      tbody.append(
        h('tr', { class: hl.has(i) ? 'is-hl' : undefined }, ...r.map((c) => td(c, ctx))),
      );
    }
    if (rows.length > n) {
      tbody.append(
        h(
          'tr',
          null,
          h(
            'td',
            { colspan: o.columns.length },
            button(t('ui.out.showAllRows', { count: rows.length }), () => fill(rows.length)),
          ),
        ),
      );
    }
    ths.forEach((th, c) =>
      th.setAttribute(
        'aria-sort',
        c === sortCol ? (sortDir === 1 ? 'ascending' : 'descending') : 'none',
      ),
    );
  };

  // Sortable header: click cycles ascending -> descending -> none.
  const headRow = h(
    'tr',
    null,
    ...o.columns.map((c, ci) => {
      const arrow = h('span', { class: 'th-sort', 'aria-hidden': 'true' }, '');
      const th = h(
        'th',
        { 'aria-sort': 'none' },
        h(
          'button',
          {
            type: 'button',
            class: 'th-btn',
            title: t('ui.out.sortBy', { col: c }),
            onclick: () => {
              if (sortCol === ci) {
                if (sortDir === 1) sortDir = -1;
                else sortCol = -1;
              } else {
                sortCol = ci;
                sortDir = 1;
              }
              ths.forEach((t2, k) => {
                const a = t2.querySelector('.th-sort')!;
                a.textContent = k === sortCol ? (sortDir === 1 ? ' ▲' : ' ▼') : '';
              });
              fill(ROW_LIMIT);
            },
          },
          c,
          arrow,
        ),
      );
      ths.push(th);
      return th;
    }),
  );

  fill(ROW_LIMIT);

  const tsv = () => [o.columns, ...view().map(({ r }) => r)].map((r) => r.join('\t')).join('\n');
  const copy: HTMLButtonElement = button(t('ui.out.copyTsv'), () => copyText(tsv(), copy));

  // A search that also accepts a /regex/ (name globs, CRC patterns...).
  const search = h('input', {
    type: 'search',
    class: 'out-filter',
    placeholder: t('ui.out.filterRegex'),
    'aria-label': t('ui.out.filterLabel'),
    spellcheck: false,
    oninput: (e: Event) => {
      const raw = (e.target as HTMLInputElement).value.trim();
      const m = raw.match(/^\/(.+)\/([a-z]*)$/);
      rx = null;
      query = '';
      if (m) {
        try {
          rx = new RegExp(m[1]!, m[2]);
        } catch {
          query = raw.toLowerCase();
        }
      } else query = raw.toLowerCase();
      fill(ROW_LIMIT);
    },
  }) as HTMLInputElement;

  const selects = o.columns.flatMap((c, ci) => {
    if (!isEnum(ci)) return [];
    const sel = h(
      'select',
      {
        class: 'out-colfilter',
        'aria-label': t('ui.out.filterCol', { col: c }),
        onchange: (e: Event) => {
          colPick[ci] = (e.target as HTMLSelectElement).value;
          fill(ROW_LIMIT);
        },
      },
      h('option', { value: '' }, t('ui.out.colAll', { col: c })),
      ...[...distinct[ci]!].sort().map((v) => h('option', { value: v }, v || '—')),
    ) as HTMLSelectElement;
    return [sel];
  });

  const reset = button(t('ui.out.reset'), () => {
    query = '';
    rx = null;
    sortCol = -1;
    sortDir = 1;
    colPick.fill('');
    search.value = '';
    for (const s of selects) (s as HTMLSelectElement).value = '';
    for (const th of ths) th.querySelector('.th-sort')!.textContent = '';
    fill(ROW_LIMIT);
  });

  // Tiny tables stay plain; filters and dropdowns only appear once rows pile up. Headers always sort.
  const actions: Child[] = big ? [search, ...selects, reset, copy] : [copy];
  return h(
    'section',
    { class: 'out out-table' },
    header(o.label, meta, actions),
    h('div', { class: 'table-scroll' }, h('table', null, h('thead', null, headRow), tbody)),
  );
}

function kvBlock(o: Extract<Output, { type: 'kv' }>, ctx: OutputContext): HTMLElement {
  const copy: HTMLButtonElement = button(t('ui.out.copy'), () =>
    copyText(o.entries.map(([k, v]) => `${k}: ${v}`).join('\n'), copy),
  );
  const dl = h('dl', { class: 'kv' });
  const fill = (q: string) => {
    clear(dl);
    for (const [k, v] of o.entries) {
      if (q && !`${k} ${v}`.toLowerCase().includes(q)) continue;
      dl.append(
        h('dt', null, k, h('span', { class: 'visually-hidden' }, ': ')),
        h('dd', null, ...flagged(v, ctx)),
      );
    }
  };
  fill('');
  const filter = o.entries.length >= FILTER_MIN_ROWS ? filterBox(fill) : null;
  return h('section', { class: 'out out-kv' }, header(o.label, null, [filter, copy]), dl);
}

export function imageCanvas(img: RgbaImage): HTMLCanvasElement {
  const canvas = h('canvas', { class: 'out-canvas', width: img.width, height: img.height });
  const c2d = canvas.getContext('2d');
  if (c2d)
    c2d.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  canvas.title = t('ui.out.zoomHint');
  canvas.addEventListener('click', () => canvas.classList.toggle('is-actual'));
  return canvas;
}

function imageBlock(o: Extract<Output, { type: 'image' }>, ctx: OutputContext): HTMLElement {
  const canvas = imageCanvas(o.image);
  // Piping an image (e.g. a bit plane hiding a QR code) sends it as a lossless PNG.
  const asPng = (): RawInput => ({
    bytes: encodePng({
      width: o.image.width,
      height: o.image.height,
      data: o.image.data,
      channels: 4,
      depth: 8,
    }),
    name: o.filename ?? 'image.png',
  });
  return h(
    'section',
    { class: 'out out-image' },
    header(o.label, `${o.image.width}×${o.image.height}`, [
      button(t('ui.out.downloadPng'), () =>
        canvas.toBlob((b) => b && downloadBytes(b, o.filename ?? 'image.png'), 'image/png'),
      ),
      pipeSelect(asPng, ctx),
    ]),
    h('div', { class: 'canvas-frame' }, canvas),
  );
}

function filesBlock(o: Extract<Output, { type: 'files' }>, ctx: OutputContext): HTMLElement {
  return h(
    'section',
    { class: 'out out-files' },
    header(o.label ?? t('ui.out.files'), t('ui.out.fileCount', { count: o.files.length }), []),
    h(
      'ul',
      { class: 'files' },
      ...o.files.map((f) =>
        h(
          'li',
          null,
          h('span', { class: 'file-name' }, f.name),
          h(
            'span',
            { class: 'file-meta' },
            formatSize(f.blob ? f.blob.size : f.data.length),
            f.note ? ` · ${f.note}` : '',
          ),
          h(
            'span',
            { class: 'out-actions' },
            button(t('ui.out.download'), () =>
              downloadBytes(f.blob ?? f.data, f.name.split('/').pop() || 'file.bin'),
            ),
            pipeSelect(
              () => (f.blob ? { file: f.blob, name: f.name } : { bytes: f.data, name: f.name }),
              ctx,
            ),
          ),
        ),
      ),
    ),
  );
}

/** Draw a vector picture to a canvas (twice its size, for sharp edges) and save it as a PNG. */
async function savePictureAsPng(img: HTMLImageElement, filename: string): Promise<void> {
  await img.decode();
  const scale = 2;
  const canvas = h('canvas', {
    width: Math.max(1, Math.round((img.naturalWidth || 300) * scale)),
    height: Math.max(1, Math.round((img.naturalHeight || 150) * scale)),
  });
  const c2d = canvas.getContext('2d');
  if (!c2d) return;
  c2d.drawImage(img, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((b) => b && downloadBytes(b, filename), 'image/png');
}

/**
 * Print one block alone: a print style hides the rest of the page while the class is set
 * (print() returns once the print dialog has closed).
 */
function printBlock(block: HTMLElement): void {
  block.classList.add('print-target');
  document.body.classList.add('print-one');
  try {
    window.print();
  } finally {
    block.classList.remove('print-target');
    document.body.classList.remove('print-one');
  }
}

function pictureBlock(o: Extract<Output, { type: 'picture' }>, ctx: OutputContext): HTMLElement {
  const url = URL.createObjectURL(new Blob([o.data as BlobPart], { type: o.mime }));
  const vector = o.mime === 'image/svg+xml';
  const img = h('img', {
    class: vector ? 'out-picture out-vector' : 'out-picture',
    src: url,
    alt: o.label ?? 'Embedded image',
  });
  const name = o.filename ?? `image.${o.mime.split('/')[1]?.split('+')[0] ?? 'bin'}`;
  const block: HTMLElement = h(
    'section',
    { class: 'out out-image' },
    header(o.label ?? t('ui.out.picture'), `${o.mime} · ${formatSize(o.data.length)}`, [
      button(t(vector ? 'ui.out.downloadSvg' : 'ui.out.download'), () =>
        downloadBytes(o.data, name),
      ),
      // A drawn picture (SVG) can also be saved as a PNG or printed.
      vector
        ? button(t('ui.out.downloadPng'), () =>
            savePictureAsPng(img, name.replace(/\.svg$/i, '') + '.png'),
          )
        : null,
      vector ? button(t('ui.out.print'), () => printBlock(block)) : null,
      pipeSelect(() => ({ bytes: o.data, name }), ctx),
    ]),
    h('div', { class: 'canvas-frame' }, img),
  );
  return block;
}

/**
 * Object URLs of the players on screen. Drawing a new result revokes them, so re-running a tool
 * many times does not keep every past sound alive.
 */
let audioUrls: string[] = [];

function releaseAudio(): void {
  for (const url of audioUrls) URL.revokeObjectURL(url);
  audioUrls = [];
}

function audioBlock(o: Extract<Output, { type: 'audio' }>, ctx: OutputContext): HTMLElement {
  const mime = o.mime ?? 'audio/wav';
  const blob = o.data instanceof Blob ? o.data : new Blob([o.data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  audioUrls.push(url);
  const name = o.filename ?? `audio.${mime.split('/')[1] ?? 'bin'}`;
  const data = o.data;
  const raw = (): RawInput => (data instanceof Blob ? { file: data, name } : { bytes: data, name });
  const label = o.label ?? t('ui.out.audio');
  const info = `${mime} · ${formatSize(blob.size)}`;
  const meta = h('span', null, info);
  const player = h('audio', {
    class: 'out-audio',
    controls: true,
    preload: 'metadata',
    src: url,
    'aria-label': label,
  });
  player.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(player.duration)) {
      meta.textContent = `${info} · ${player.duration.toFixed(2)} s`;
    }
  });
  return h(
    'section',
    { class: 'out out-audio-block' },
    header(label, meta, [
      button(t('ui.out.download'), () => downloadBytes(blob, name)),
      pipeSelect(raw, ctx, (tool) => tool.input === 'audio'),
    ]),
    h('div', { class: 'audio-frame' }, player),
  );
}

function actionsBlock(o: Extract<Output, { type: 'actions' }>, ctx: OutputContext): HTMLElement {
  return h(
    'section',
    { class: 'out out-actions-block' },
    o.label ? h('div', { class: 'out-head' }, h('span', { class: 'out-label' }, o.label)) : null,
    h(
      'div',
      { class: 'action-row' },
      ...o.actions.map((a) =>
        button(
          a.label,
          () => {
            const open = a.open;
            if (open) ctx.pipe(open.tool, { text: open.text }, a.options);
            else ctx.setOptions?.(a.options);
          },
          a.primary ? 'btn-run' : 'btn-ghost',
        ),
      ),
    ),
  );
}

/**
 * The ↑/↓ button pressed last: a move re-runs the tool and the whole output is drawn again, so
 * the next reorder block of the same option puts the focus back on that item's button (keyboard
 * users can press again instead of tabbing back from the top).
 */
let reorderFocus: { option: string; id: string; dir: 'up' | 'down' } | null = null;

/**
 * A drag in progress in a reorder list. Every move re-runs the tool; a result that arrived in
 * the middle of the next drag would replace the list under the pointer and lose that drop, so
 * the tool view waits for {@link dragSettled} before drawing a new result.
 */
let dragEnd: { done: Promise<void>; finish: () => void } | null = null;
const DRAG_LIMIT_MS = 20_000; // a drag whose dragend never comes stops holding results back

export function dragSettled(): Promise<void> {
  return dragEnd?.done ?? Promise.resolve();
}

function startDrag(): void {
  dragEnd?.finish();
  let finish = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  const timer = setTimeout(() => endDrag(), DRAG_LIMIT_MS);
  dragEnd = {
    done,
    finish: () => {
      clearTimeout(timer);
      finish();
    },
  };
}

function endDrag(): void {
  const d = dragEnd;
  dragEnd = null;
  d?.finish();
}

/** Between the button press and the first move (when dragstart fires) the list must stay too. */
let nativeDrag = false;
function pressItem(ev: PointerEvent): void {
  if (ev.button !== 0) return;
  startDrag();
  // A native drag swallows the pointerup: dragend ends the hold instead.
  window.addEventListener('pointerup', () => nativeDrag || endDrag(), { once: true });
}

function reorderBlock(o: Extract<Output, { type: 'reorder' }>, ctx: OutputContext): HTMLElement {
  const items = [...o.items];
  const list = h('ol', { class: 'reorder' });
  const buttons = new Map<string, { up: HTMLButtonElement; down: HTMLButtonElement }>();
  const commit = () => ctx.setOptions?.({ [o.option]: items.map((i) => i.id).join(' ') });
  const move = (from: number, to: number, dir?: 'up' | 'down') => {
    if (to < 0 || to >= items.length || from === to) return;
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it!);
    reorderFocus = dir ? { option: o.option, id: it!.id, dir } : null;
    draw();
    focusMoved();
    commit();
  };
  const focusMoved = () => {
    const f = reorderFocus;
    const b = f && f.option === o.option ? buttons.get(f.id) : undefined;
    if (!f || !b) return;
    // At the top (or bottom) the pressed button is disabled: the other one keeps the focus.
    const target =
      f.dir === 'up' ? (b.up.disabled ? b.down : b.up) : b.down.disabled ? b.up : b.down;
    target.focus();
  };
  let dragFrom = -1;
  const draw = () => {
    clear(list);
    buttons.clear();
    items.forEach((it, i) => {
      const up = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost',
          'aria-label': t('ui.reorder.up', { item: it.label }),
          disabled: i === 0,
          onclick: () => move(i, i - 1, 'up'),
        },
        '↑',
      );
      const down = h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost',
          'aria-label': t('ui.reorder.down', { item: it.label }),
          disabled: i === items.length - 1,
          onclick: () => move(i, i + 1, 'down'),
        },
        '↓',
      );
      buttons.set(it.id, { up, down });
      list.append(
        h(
          'li',
          {
            class: 'reorder-item',
            draggable: 'true',
            onpointerdown: pressItem,
            ondragstart: (ev: DragEvent) => {
              dragFrom = i;
              nativeDrag = true;
              if (!dragEnd) startDrag();
              ev.dataTransfer?.setData('text/plain', it.id);
            },
            ondragend: () => {
              nativeDrag = false;
              endDrag();
            },
            ondragover: (ev: DragEvent) => ev.preventDefault(),
            ondrop: (ev: DragEvent) => {
              ev.preventDefault();
              move(dragFrom, i);
            },
          },
          h('span', { class: 'reorder-grip', 'aria-hidden': 'true' }, '⋮⋮'),
          h('span', { class: 'reorder-label' }, it.label),
          it.detail ? h('span', { class: 'reorder-detail' }, it.detail) : null,
          h('span', { class: 'reorder-btns' }, up, down),
        ),
      );
    });
  };
  draw();
  // Drawn again after a move: once the block is in the page, the focus goes back.
  if (reorderFocus?.option === o.option) {
    queueMicrotask(() => {
      focusMoved();
      reorderFocus = null;
    });
  }
  return h(
    'section',
    { class: 'out out-reorder' },
    header(o.label, t('ui.reorder.hint'), []),
    list,
  );
}

function noteBlock(o: Extract<Output, { type: 'note' }>, ctx: OutputContext): HTMLElement {
  return h(
    'p',
    { class: `note note-${o.level}`, role: o.level === 'error' ? 'alert' : undefined },
    ...flagged(o.text, ctx),
  );
}

export function renderResult(result: ToolResult, ctx: OutputContext): HTMLElement[] {
  releaseAudio(); // the previous result's players are about to be replaced
  return result.map((o) => {
    switch (o.type) {
      case 'text':
        return textBlock(o, ctx);
      case 'bytes':
        return bytesBlock(o, ctx);
      case 'table':
        return tableBlock(o, ctx);
      case 'kv':
        return kvBlock(o, ctx);
      case 'image':
        return imageBlock(o, ctx);
      case 'files':
        return filesBlock(o, ctx);
      case 'note':
        return noteBlock(o, ctx);
      case 'picture':
        return pictureBlock(o, ctx);
      case 'audio':
        return audioBlock(o, ctx);
      case 'map':
        return mapBlock(o);
      case 'actions':
        return actionsBlock(o, ctx);
      case 'reorder':
        return reorderBlock(o, ctx);
      case 'sandbox':
        return sandboxBlock(o);
      case 'analysis':
        return renderAnalysis(o.result, ctx);
      case 'gallery':
        return renderGallery(o, ctx);
    }
  });
}
