import { selectFlags } from '../core/flags';
import { resultToText } from '../core/result-text';
import { CancelledError, Runner } from '../core/runner';
import { getTool, TOOLS } from '../core/registry';
import type { AnyTool, Sample } from '../core/types';
import { getLocale, LOCALES, isLocale, onLocaleChange, setLocale, t } from '../i18n';
import { toolDescription, toolName } from '../i18n/tool-text';
import { formatSize, isValidUtf8, printableRatio, utf8Decode, utf8Encode } from '../lib/bytes';
import { clear, copyText, debounce, h } from './dom';
import { renderAnalysis } from './analysis-view';
import type { AnalysisSource } from './analysis-lessons';
import { renderCracking } from './cracking-view';
import { guideTitle, guideWhen, guidesFor, pickFor } from './guides';
import { search } from './search';
import {
  groupName,
  placeOf,
  sectionBlurb,
  sectionName,
  SECTIONS,
  type TaxSection,
} from './taxonomy';
import { flagPatternError, flagSettings } from './settings';
import { renderTool, setPending } from './tool-view';
import { holdFile } from './unload-guard';

/** Sidebar sections the visitor unfolded, kept while they move between pages. */
const openSections = new Set<string>();

export function mountApp(root: HTMLElement): void {
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  let nav = h('nav');
  let guideBox = h('div');
  let searchBox = h('input');
  let menuBtn = h('button');
  let resLink = h('a');
  let recipeLink = h('a');
  let crackLink = h('a');
  let current = '';

  /** Everything around <main>; rebuilt when the language changes. */
  function buildChrome(): Node[] {
    nav = h('nav', { class: 'toollist', 'aria-label': t('ui.nav.label') });
    guideBox = h('div', { class: 'nav-guide', 'aria-live': 'polite' });
    searchBox = h('input', {
      type: 'search',
      class: 'search',
      placeholder: t('ui.search.placeholder'),
      'aria-label': t('ui.search.placeholder'),
      'aria-keyshortcuts': '/',
      autocomplete: 'off',
      spellcheck: false,
      oninput: () => renderNav(),
      onkeydown: (ev: KeyboardEvent) => {
        if (ev.key === 'Enter') {
          const first = search(searchBox.value)[0];
          if (first) location.hash = `#/tool/${first.id}`;
        } else if (ev.key === 'Escape') {
          searchBox.value = '';
          renderNav();
          searchBox.blur();
        }
      },
    });
    resLink = h(
      'a',
      {
        class: 'side-link',
        href: '#/resources',
        'aria-current': current === 'resources' ? 'page' : undefined,
      },
      t('ui.resources.navLink'),
    );
    recipeLink = h(
      'a',
      {
        class: 'side-link',
        href: '#/recipe',
        'aria-current': current === 'recipe' ? 'page' : undefined,
      },
      t('ui.recipe.navLink'),
    );
    crackLink = h(
      'a',
      {
        class: 'side-link',
        href: '#/cracking',
        'aria-current': current === 'cracking' ? 'page' : undefined,
      },
      t('ui.cracking.navLink'),
    );
    const brand = () =>
      h(
        'a',
        { class: 'brand', href: '#/' },
        h('span', { class: 'pennant', 'aria-hidden': 'true' }),
        h('span', null, 'find the flag'),
      );
    const sidebar = h(
      'aside',
      {
        class: 'sidebar',
        id: 'sidebar',
        // A link to the page already on screen changes no hash: the open menu must close anyway.
        onclick: (ev: MouseEvent) => {
          if ((ev.target as Element).closest('a')) setMenu(false);
        },
      },
      h('div', { class: 'sidebar-head' }, brand(), languagePicker('lang-side')),
      h(
        'div',
        { class: 'search-wrap' },
        searchBox,
        h('kbd', { class: 'search-kbd', 'aria-hidden': 'true' }, '/'),
      ),
      guideBox,
      recipeLink,
      crackLink,
      resLink,
      nav,
      settingsPanel(),
    );
    menuBtn = h(
      'button',
      {
        type: 'button',
        class: 'menu-btn',
        'aria-label': t('ui.nav.menu'),
        'aria-controls': 'sidebar',
        'aria-expanded': 'false',
        onclick: () => setMenu(!root.classList.contains('nav-open')),
      },
      h('span', { class: 'menu-icon', 'aria-hidden': 'true' }, '☰'),
      h('span', { class: 'menu-label', 'aria-hidden': 'true' }, t('ui.nav.menu')),
    );
    const topbar = h(
      'header',
      { class: 'topbar' },
      brand(),
      h('div', { class: 'topbar-actions' }, languagePicker('lang-top'), menuBtn),
    );
    const skip = h(
      'a',
      {
        class: 'skip',
        href: '#main',
        // The hash is the route: following the link would leave the page for the home page.
        onclick: (ev: MouseEvent) => {
          ev.preventDefault();
          main.focus();
        },
      },
      t('ui.skip'),
    );
    return [skip, topbar, sidebar];
  }

  /** Open or close the full-screen tool list of small screens. */
  function setMenu(open: boolean) {
    root.classList.toggle('nav-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  }

  /** One tool row: the name is the link, the one-line description sits under it. */
  const navItem = (x: AnyTool, where?: string) =>
    h(
      'li',
      { class: 'nav-item' },
      h(
        'a',
        { href: `#/tool/${x.id}`, 'aria-current': x.id === current ? 'page' : undefined },
        toolName(x),
      ),
      h('span', { class: 'nav-desc' }, toolDescription(x)),
      where ? h('span', { class: 'nav-where' }, where) : null,
    );

  function renderNav() {
    clear(nav);
    clear(guideBox);
    const q = searchBox.value.trim();
    // While searching, the page links step aside so the answer sits right under the box.
    root.classList.toggle('is-searching', !!q);
    if (!q) {
      // Browsing: one folding section per kind of task, its groups inside.
      for (const sec of SECTIONS) nav.append(navSection(sec));
      return;
    }
    // Searching: when several tools share the task, say which to pick; then every match, best first.
    for (const g of guidesFor(q)) {
      const rows = pickFor(g, q).flatMap(([id, when]) => {
        const tool = getTool(id);
        return tool && !tool.hidden
          ? [
              h(
                'li',
                null,
                h('a', { href: `#/tool/${id}` }, toolName(tool)),
                h('span', { class: 'nav-desc' }, guideWhen(g, id, when)),
              ),
            ]
          : [];
      });
      guideBox.append(
        h('section', { class: 'guide' }, h('h2', null, guideTitle(g)), h('ol', null, ...rows)),
      );
    }
    const results = search(q);
    if (!results.length) {
      nav.append(h('p', { class: 'nav-empty' }, t('ui.search.none')));
      return;
    }
    nav.append(
      h(
        'div',
        { class: 'navgroup' },
        h('h2', null, t('ui.nav.results', { count: results.length })),
        h(
          'ul',
          null,
          ...results.map((x) => {
            const p = placeOf(x.id);
            return navItem(x, p && `${sectionName(p.section)} › ${groupName(p.section, p.group)}`);
          }),
        ),
      ),
    );
  }

  function navSection(sec: TaxSection): HTMLElement {
    const ids = sec.groups.flatMap((g) => g.tools);
    const open = openSections.has(sec.id) || ids.includes(current);
    const box = h(
      'details',
      { class: 'navsec', open },
      h(
        'summary',
        null,
        h('span', { class: 'navsec-name' }, sectionName(sec)),
        h('span', { class: 'navsec-n' }, String(ids.filter((id) => getTool(id)).length)),
      ),
      ...sec.groups.map((g) => {
        const tools = g.tools.map((id) => getTool(id)).filter((x): x is AnyTool => !!x);
        return tools.length
          ? h(
              'div',
              { class: 'navgroup' },
              sec.groups.length > 1 ? h('h3', null, groupName(sec, g)) : null,
              h('ul', null, ...tools.map((x) => navItem(x))),
            )
          : null;
      }),
    );
    box.addEventListener('toggle', () => {
      if (box.open) openSections.add(sec.id);
      else openSections.delete(sec.id);
    });
    return box;
  }

  let teardown: (() => void) | null = null;
  let routeSeq = 0;
  /**
   * Heavy pages (the recipe workshop pulls every operation) are their own chunks, fetched on the
   * first visit. A newer route wins over a late chunk. A chunk that fails to load is most often a
   * tab left open across a deploy (old hashed files gone): reload once to get the new build.
   */
  function lazyPage(load: () => Promise<(into: HTMLElement) => (() => void) | void>) {
    const seq = routeSeq;
    load().then(
      (render) => {
        reloadFlag(false);
        if (seq !== routeSeq) return;
        teardown = render(main) ?? null;
      },
      (err: unknown) => {
        console.error(err);
        if (reloadFlag(true)) location.reload();
      },
    );
  }
  /** Set (true) or clear the one-reload guard; true when this call set it. */
  function reloadFlag(set: boolean): boolean {
    try {
      if (!set) {
        sessionStorage.removeItem('ftf.chunk-reload');
        return false;
      }
      if (sessionStorage.getItem('ftf.chunk-reload')) return false;
      sessionStorage.setItem('ftf.chunk-reload', '1');
      return true;
    } catch {
      return false; // Storage blocked: never reload in a loop.
    }
  }
  function route() {
    routeSeq++;
    teardown?.();
    teardown = null;
    clear(main);
    setMenu(false);
    const m = location.hash.match(/^#\/tool\/([a-z0-9-]+)/i);
    const tool = m ? getTool(m[1]!.toLowerCase()) : undefined;
    const onResources = /^#\/resources\b/.test(location.hash);
    const onCracking = /^#\/cracking\b/.test(location.hash);
    const recipe = location.hash.match(/^#\/recipe(?:\/([A-Za-z0-9_-]*))?$/);
    current =
      tool?.id ?? (onResources ? 'resources' : onCracking ? 'cracking' : recipe ? 'recipe' : '');
    if (onResources) resLink.setAttribute('aria-current', 'page');
    else resLink.removeAttribute('aria-current');
    if (onCracking) crackLink.setAttribute('aria-current', 'page');
    else crackLink.removeAttribute('aria-current');
    if (recipe) recipeLink.setAttribute('aria-current', 'page');
    else recipeLink.removeAttribute('aria-current');
    if (tool) {
      document.title = `${toolName(tool)} · Find The Flag`;
      teardown = renderTool(tool, main, (id) => {
        const next = `#/tool/${id}`;
        // Sent to the tool already open (base64 twice, the XSS sandbox): no hashchange comes.
        if (location.hash === next) route();
        else location.hash = next;
      });
    } else if (recipe) {
      document.title = `${t('ui.recipe.title')} · Find The Flag`;
      const id = recipe[1] ?? '';
      lazyPage(async () => {
        const { renderRecipe } = await import('./recipe-view');
        return (into) => renderRecipe(into, id);
      });
    } else if (onCracking) {
      document.title = `${t('ui.cracking.title')} · Find The Flag`;
      renderCracking(main);
    } else if (onResources) {
      document.title = `${t('ui.resources.title')} · Find The Flag`;
      lazyPage(async () => {
        const { renderResources } = await import('./resources');
        return (into) => renderResources(into);
      });
    } else {
      document.title = t('ui.title');
      if (!/^(#\/?)?$/.test(location.hash)) {
        const path = location.hash.slice(0, 80);
        main.append(
          h('p', { class: 'note note-warn', role: 'status' }, t('ui.unknownPage', { path })),
        );
      }
      teardown = renderHome(main);
    }
    // Drawing the list again empties it for a moment, which would send it back to the top.
    const sidebar = nav.closest('.sidebar');
    const scrolled = sidebar?.scrollTop ?? 0;
    renderNav();
    if (sidebar) sidebar.scrollTop = scrolled;
  }

  /** The hash changed: another page, read from its top. */
  function navigate() {
    route();
    window.scrollTo(0, 0);
    // The link that was followed is gone with the old page or list: a keyboard or screen reader
    // user goes on from the new page, not from the start of the document.
    if (!document.activeElement || document.activeElement === document.body) {
      main.focus({ preventScroll: true });
    }
  }

  function render() {
    const query = searchBox.value;
    const focused = document.activeElement?.id;
    root.replaceChildren(...buildChrome(), main);
    searchBox.value = query;
    route();
    if (focused === 'lang-side' || focused === 'lang-top') {
      document.getElementById(focused)?.focus({ preventScroll: true });
    }
  }

  document.addEventListener('keydown', (ev) => {
    const target = ev.target as HTMLElement;
    const typing = target.closest('input, textarea, select, [contenteditable]');
    if (ev.key === '/' && !typing) {
      ev.preventDefault();
      searchBox.focus();
      searchBox.select();
    } else if (ev.key === 'Escape' && root.classList.contains('nav-open')) {
      setMenu(false);
      menuBtn.focus();
    }
  });
  window.addEventListener('hashchange', navigate);
  onLocaleChange(render);
  render();
}

function languagePicker(id: string): HTMLElement {
  const sel = h(
    'select',
    {
      id,
      class: 'lang',
      onchange: () => {
        if (isLocale(sel.value)) void setLocale(sel.value, { remember: true });
      },
    },
    ...LOCALES.map((l) =>
      h('option', { value: l.id, selected: l.id === getLocale(), lang: l.id }, l.name),
    ),
  );
  return h(
    'label',
    { class: 'lang-wrap', for: id },
    h('span', { class: 'visually-hidden' }, t('ui.lang.label')),
    h('span', { class: 'lang-icon', 'aria-hidden': 'true' }, '文A'),
    sel,
  );
}

function settingsPanel(): HTMLElement {
  const error = h('p', { class: 'flag-pattern-error', role: 'alert' });
  /** A pattern that does not compile is not used: say so instead of scanning without it. */
  const check = () => {
    const message = flagPatternError(input.value);
    error.textContent = message ?? '';
    error.hidden = message === null;
    input.setAttribute('aria-invalid', String(message !== null));
  };
  const input = h('input', {
    type: 'text',
    class: 'flag-pattern',
    value: flagSettings.pattern,
    placeholder: t('ui.flagFormat.placeholder', { example: String.raw`RM\{[^}]+\}` }),
    spellcheck: false,
    'aria-label': t('ui.flagFormat.inputLabel'),
    onchange: () => {
      check();
      flagSettings.set(input.value);
    },
  });
  check();
  return h(
    'details',
    { class: 'settings' },
    h('summary', null, t('ui.flagFormat.title')),
    h('p', null, t('ui.flagFormat.help')),
    input,
    error,
    h('p', { class: 'fine' }, t('ui.flagFormat.privacy')),
  );
}

// ---------- home: triage ----------

const TRIAGE_READ_LIMIT = 8 * 1024 * 1024;
/** The analysis reads at most this much of a file; the rest is left out and said so. */
const ANALYZE_READ_LIMIT = 64 * 1024 * 1024;
/** Pasted text shorter than this is not worth an analysis. */
const ANALYZE_MIN_TEXT = 8;

function sampleFrom(text: string | null, bytes: Uint8Array, name?: string): Sample {
  return { text, bytes, name };
}

function rank(sample: Sample) {
  const out: {
    tool: AnyTool;
    score: number;
    reason?: string;
    options?: Record<string, unknown>;
  }[] = [];
  for (const tool of TOOLS) {
    if (!tool.detect) continue;
    if (sample.text === null && tool.input === 'text') continue;
    try {
      const d = tool.detect(sample);
      if (d && d.score >= 0.25)
        out.push({ tool, score: d.score, reason: d.reason, options: d.options });
    } catch {
      // A detector that throws simply does not vote.
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 8);
}

/**
 * What was pasted or dropped on the home page, kept while the visitor tries the suggested tools:
 * Back (or a change of language) shows the same input and suggestions again.
 */
const homeInput: {
  text: string;
  file: { bytes: Uint8Array; name: string; handle: File } | null;
} = { text: '', file: null };

function renderHome(main: HTMLElement): () => void {
  const guard = Symbol('home-file');
  let { file } = homeInput;
  /** The page was left: a delayed update must not start an analysis for it. */
  let gone = false;
  const results = h('div', { class: 'triage-results', 'aria-live': 'polite' });
  const fileInput = h('input', {
    type: 'file',
    hidden: true,
    onchange: () => {
      const f = fileInput.files?.[0];
      if (f) void takeFile(f);
      fileInput.value = '';
    },
  });
  const ta = h('textarea', {
    class: 'triage-input',
    spellcheck: false,
    autocomplete: 'off',
    placeholder: t('ui.home.placeholder'),
    'aria-label': t('ui.home.inputLabel'),
    value: homeInput.text,
    oninput: () => {
      homeInput.text = ta.value;
      homeInput.file = file = null;
      holdFile(guard, false);
      queueUpdate();
    },
  });
  const queueUpdate = debounce(() => update(), 120);
  const clearBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-ghost',
      onclick: () => {
        homeInput.text = ta.value = '';
        homeInput.file = file = null;
        holdFile(guard, false);
        update();
        ta.focus();
      },
    },
    t('ui.input.clear'),
  );

  // The automatic analysis: the `analyze` tool in a worker of its own, stoppable, shown above the guesses.
  const analysis = h('div', { class: 'analysis-slot', 'aria-live': 'polite' });
  const runner = new Runner();
  let runToken = 0;
  let stoppedToken = 0;

  function stopAnalysis() {
    runToken++;
    runner.cancel();
    clear(analysis);
  }

  /** What to analyse right now, or null when there is nothing (or too little) on screen. */
  function currentJob(): {
    name?: string;
    load: () => Promise<AnalysisSource>;
    cut: number;
  } | null {
    if (file) {
      const f = file;
      return {
        name: f.name,
        cut: f.handle.size > ANALYZE_READ_LIMIT ? ANALYZE_READ_LIMIT : 0,
        load: async () => {
          const bytes =
            f.handle.size <= TRIAGE_READ_LIMIT
              ? f.bytes
              : new Uint8Array(await f.handle.slice(0, ANALYZE_READ_LIMIT).arrayBuffer());
          const big = f.handle.size > TRIAGE_READ_LIMIT;
          return {
            bytes,
            name: f.name,
            raw: big
              ? { file: f.handle, name: f.name }
              : { bytes: f.bytes, file: f.handle, name: f.name },
          };
        },
      };
    }
    // Gate on the trimmed length, but analyse the RAW text: boundary special spaces (U+2000…,
    // U+202F) carry Holloway bits, and trimming would drop them before the decoders run.
    if (ta.value.trim().length < ANALYZE_MIN_TEXT) return null;
    const raw = ta.value.replace(/\n$/, '');
    return {
      cut: 0,
      load: () => {
        const bytes = utf8Encode(raw);
        return Promise.resolve({ bytes, raw: { text: raw } });
      },
    };
  }

  const queueAnalysis = debounce(() => void runAnalysis(), 250);

  async function runAnalysis() {
    const job = gone ? null : currentJob();
    if (!job) return;
    const token = ++runToken;
    clear(analysis);
    analysis.append(
      h(
        'div',
        { class: 'an-busy', role: 'status' },
        h('span', null, t('ui.analysis.running')),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              stoppedToken = token;
              runner.cancel();
            },
          },
          t('ui.analysis.stop'),
        ),
      ),
    );
    try {
      const source = await job.load();
      if (token !== runToken) return;
      const result = await runner.run('analyze', { bytes: source.bytes, name: source.name }, {});
      if (token !== runToken) return;
      const found = result.find((o) => o.type === 'analysis');
      clear(analysis);
      if (!found || found.type !== 'analysis') return;
      if (job.cut) {
        analysis.append(
          h(
            'p',
            { class: 'note note-warn' },
            t('ui.analysis.truncated', { size: formatSize(job.cut) }),
          ),
        );
      }
      analysis.append(
        renderAnalysis(
          found.result,
          {
            highlight: selectFlags(resultToText(result), flagSettings.regex, flagSettings.pattern),
            pipe: (id, raw, options) => {
              setPending(id, raw, options);
              location.hash = `#/tool/${id}`;
            },
          },
          source,
        ),
      );
    } catch (e) {
      if (token !== runToken) return;
      clear(analysis);
      if (e instanceof CancelledError && stoppedToken === token) {
        analysis.append(
          h(
            'div',
            { class: 'an-busy' },
            h('span', null, t('ui.analysis.stopped')),
            h(
              'button',
              { type: 'button', class: 'btn', onclick: () => void runAnalysis() },
              t('ui.analysis.rerun'),
            ),
          ),
        );
      } else if (!(e instanceof CancelledError)) {
        analysis.append(
          h(
            'p',
            { class: 'note note-error', role: 'alert' },
            t('ui.analysis.failed', { message: e instanceof Error ? e.message : String(e) }),
          ),
        );
      }
    }
  }

  async function takeFile(f: File) {
    // Detectors only need the start of a big file; the full handle goes to the chosen tool.
    const head = f.size > TRIAGE_READ_LIMIT ? f.slice(0, TRIAGE_READ_LIMIT) : f;
    const bytes = new Uint8Array(await head.arrayBuffer());
    if (gone) return;
    homeInput.file = file = { bytes, name: f.name, handle: f };
    holdFile(guard, true);
    homeInput.text = ta.value = '';
    update();
  }

  function update() {
    if (gone) return;
    clear(results);
    stopAnalysis();
    clearBtn.hidden = !file && !ta.value;
    let sample: Sample;
    if (file) {
      const textual = isValidUtf8(file.bytes) && printableRatio(file.bytes) > 0.9;
      sample = sampleFrom(textual ? utf8Decode(file.bytes) : null, file.bytes, file.name);
      results.append(
        h(
          'p',
          { class: 'triage-file' },
          t('ui.home.fileInfo', { name: file.name, count: file.handle.size }),
        ),
      );
    } else {
      if (!ta.value.trim()) return;
      // The RAW pasted text (only a single trailing newline stripped): the detectors and any piped
      // tool must see the exact string, special spaces and all, not a trimmed copy.
      const raw = ta.value.replace(/\n$/, '');
      sample = sampleFrom(raw, utf8Encode(raw));
    }
    if (currentJob()) queueAnalysis();
    const flags = sample.text
      ? [...selectFlags(sample.text, flagSettings.regex, flagSettings.pattern)].slice(0, 5)
      : [];
    if (flags.length) {
      results.append(
        h(
          'div',
          { class: 'flag-strip' },
          h('span', { class: 'flag-strip-label' }, t('ui.home.alreadyFlag')),
          ...flags.map((f) => {
            const b: HTMLButtonElement = h(
              'button',
              { type: 'button', class: 'flag-chip', onclick: () => copyText(f, b) },
              f,
            );
            return b;
          }),
        ),
      );
    }
    const ranked = rank(sample);
    if (!ranked.length) {
      results.append(h('p', { class: 'empty' }, t('ui.home.noGuess')));
      return;
    }
    results.append(
      h('h2', { class: 'triage-h' }, t('ui.home.looksLike')),
      h(
        'ol',
        { class: 'guesses' },
        ...ranked.map((r) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                class: 'guess',
                onclick: () => {
                  setPending(
                    r.tool.id,
                    file
                      ? file.handle.size > TRIAGE_READ_LIMIT
                        ? { file: file.handle, name: file.name }
                        : { bytes: file.bytes, file: file.handle, name: file.name }
                      : { text: sample.text ?? '' },
                    r.options,
                  );
                  location.hash = `#/tool/${r.tool.id}`;
                },
              },
              h('span', {
                class: 'guess-bar',
                style: `--score:${Math.round(r.score * 100)}%`,
                'aria-hidden': 'true',
              }),
              h('span', { class: 'guess-name' }, toolName(r.tool)),
              h('span', { class: 'guess-why' }, r.reason ?? toolDescription(r.tool)),
              h('span', { class: 'guess-score' }, `${Math.round(r.score * 100)}%`),
            ),
          ),
        ),
      ),
    );
  }

  const drop = h(
    'div',
    {
      class: 'triage',
      ondragover: (ev: DragEvent) => {
        ev.preventDefault();
        drop.classList.add('is-dragging');
      },
      ondragleave: () => drop.classList.remove('is-dragging'),
      ondrop: (ev: DragEvent) => {
        ev.preventDefault();
        drop.classList.remove('is-dragging');
        const f = ev.dataTransfer?.files?.[0];
        if (f) void takeFile(f);
      },
    },
    ta,
    h(
      'div',
      { class: 'input-bar' },
      h(
        'button',
        { type: 'button', class: 'btn btn-ghost', onclick: () => fileInput.click() },
        t('ui.input.openFile'),
      ),
      clearBtn,
      h('span', { class: 'fine' }, t('ui.home.local')),
    ),
    fileInput,
  );

  main.append(
    h(
      'section',
      { class: 'home' },
      h('h1', { class: 'home-title' }, t('ui.home.title')),
      h('p', { class: 'home-lede' }, t('ui.home.lede', { count: TOOLS.length })),
      h(
        'p',
        { class: 'home-links' },
        h('a', { class: 'side-link', href: '#/recipe' }, t('ui.recipe.navLink')),
        h('a', { class: 'side-link', href: '#/cracking' }, t('ui.cracking.navLink')),
        h('a', { class: 'side-link', href: '#/resources' }, t('ui.resources.navLink')),
      ),
      drop,
      analysis,
      results,
      h(
        'div',
        { class: 'index' },
        ...SECTIONS.map((sec) => {
          const count = sec.groups.flatMap((g) => g.tools).filter((id) => getTool(id)).length;
          return h(
            'details',
            { class: 'index-cat' },
            h(
              'summary',
              null,
              h('span', { class: 'index-name' }, sectionName(sec)),
              h('span', { class: 'index-n' }, String(count)),
              h('span', { class: 'index-blurb' }, sectionBlurb(sec)),
            ),
            ...sec.groups.map((g) =>
              h(
                'div',
                { class: 'index-group' },
                sec.groups.length > 1 ? h('h3', null, groupName(sec, g)) : null,
                h(
                  'ul',
                  null,
                  ...g.tools.flatMap((id) => {
                    const tool = getTool(id);
                    return tool
                      ? [
                          h(
                            'li',
                            null,
                            h(
                              'a',
                              { href: `#/tool/${tool.id}` },
                              h('span', null, toolName(tool)),
                              h('small', null, toolDescription(tool)),
                            ),
                          ),
                        ]
                      : [];
                  }),
                ),
              ),
            ),
          );
        }),
      ),
    ),
  );
  holdFile(guard, file !== null);
  update();
  return () => {
    gone = true;
    runToken++;
    runner.cancel();
    holdFile(guard, false);
  };
}
