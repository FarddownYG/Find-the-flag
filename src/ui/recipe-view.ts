/**
 * The recipe workshop (#/recipe): chain operations on an input and watch every step live.
 *
 *   left: the operations, searchable, by category · centre: the recipe (steps, inline params,
 *   drag or Alt+↑/↓ to reorder) · right: input on top, output below.
 *
 * Every change re-bakes after a short pause, in a worker (src/recipe/bake-client.ts); the recipe
 * and a small input are mirrored in the URL so the address bar is a share link. Custom
 * operations run in the JS sandbox and, when they come from a link or a file, stay off until
 * the user has read their code and approved it.
 */
import { t } from '../i18n';
import {
  formatSize,
  fromHex,
  isValidUtf8,
  printableRatio,
  toHex,
  utf8Decode,
  utf8Encode,
} from '../lib/bytes';
import { BakeCancelled, Baker } from '../recipe/bake-client';
import { CUSTOM_TIMEOUT_MS, checkCustomOp, customId, customOp } from '../recipe/custom';
import { builtinOp, normalizeParams } from '../recipe/engine';
import { BUILTIN_OPS } from '../recipe/ops';
import {
  decodeUrlPayload,
  encodeUrlPayload,
  exportJson,
  importJson,
  LIMITS,
} from '../recipe/serialize';
import {
  OP_CATEGORIES,
  type AnyOp,
  type BakeResult,
  type CustomOpDef,
  type CustomParam,
  type CustomParamType,
  type OpCategory,
  type ParamSpec,
  type ParamValue,
  type Recipe,
  type RecipeStep,
} from '../recipe/types';
import { clear, copyText, debounce, downloadBytes, h } from './dom';
import { hexView } from './outputs';
import { createRecipeDnd, type DragSource } from './recipe-dnd';

const LIBRARY_KEY = 'ftf.recipe.custom';
/** Characters of text output drawn at once (the rest is a download away). */
const TEXT_VIEW_MAX = 200_000;
const BAKE_DELAY_MS = 200;

const CODE_TEMPLATE = `// input: Uint8Array · text: input read as UTF-8 · params: your parameters
// Return a string or bytes (Uint8Array or an array of numbers).
return text;`;

// ---------------------------------------------------------------- library

/** The custom operations saved in this browser, checked like a shared recipe (the store is only as trusted as the browser). */
function readLibrary(): CustomOpDef[] {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    // Each entry is checked on its own (one damaged entry does not cost the others), through a
    // one-step recipe document: a document keeps the custom ops its steps use.
    const out: CustomOpDef[] = [];
    for (const d of list) {
      try {
        const id = typeof d === 'object' && d !== null && 'id' in d ? String(d.id) : 'x';
        const doc = { format: 'ftf-recipe', version: 1, steps: [{ op: id }], custom: [d] };
        out.push(...importJson(JSON.stringify(doc)).custom);
      } catch {
        // Skipped: not a valid custom operation.
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveLibrary(list: CustomOpDef[]): void {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(list));
  } catch {
    // Storage full or disabled: the operation still lives in this recipe.
  }
}

const sameDef = (a: CustomOpDef, b: CustomOpDef): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- view

type InputMode = 'text' | 'hex';
type View = 'text' | 'hex';

export function renderRecipe(main: HTMLElement, payload: string): () => void {
  const baker = new Baker();
  let library = readLibrary();
  let recipe: Recipe = { steps: [], custom: [] };
  let inputMode: InputMode = 'text';
  let inputText = '';
  let file: { name: string; bytes: Uint8Array } | null = null;
  let loadError = '';

  if (payload) {
    try {
      const shared = decodeUrlPayload(payload);
      recipe = shared.recipe;
      if (shared.input) {
        if (isValidUtf8(shared.input)) inputText = utf8Decode(shared.input);
        else {
          inputMode = 'hex';
          inputText = toHex(shared.input, ' ');
        }
      }
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
    }
  }

  /** Step whose output is shown (null: the recipe's output). */
  let inspect: number | null = null;
  let view: View = 'text';
  let viewChosen = false;
  let result: BakeResult | null = null;
  let inputError = '';

  const approvedIds = (): string[] =>
    recipe.custom
      .filter((d) => library.some((l) => l.id === d.id && sameDef(l, d)))
      .map((d) => d.id);
  const pendingReview = (): CustomOpDef[] =>
    recipe.custom.filter(
      (d) =>
        recipe.steps.some((s) => s.op === d.id) &&
        !library.some((l) => l.id === d.id && sameDef(l, d)),
    );

  const opFor = (id: string): AnyOp | undefined => {
    const b = builtinOp(id);
    if (b) return b;
    const def = recipe.custom.find((d) => d.id === id) ?? library.find((d) => d.id === id);
    // Only the declaration is needed on the page: the code never runs here.
    return def ? customOp(def, () => Promise.reject(new Error('page')), false) : undefined;
  };

  // ------------------------------------------------------------ input bytes

  function inputBytes(): Uint8Array {
    inputError = '';
    if (file) return file.bytes;
    if (inputMode === 'text') return utf8Encode(inputText);
    try {
      return fromHex(inputText);
    } catch (e) {
      inputError = e instanceof Error ? e.message : String(e);
      return new Uint8Array();
    }
  }

  // ------------------------------------------------------------ elements

  const status = h('span', { class: 'rw-status', role: 'status', 'aria-live': 'polite' });
  const review = h('div', { class: 'rw-review' });
  const loadNote = h('div');
  const opSearch = h('input', {
    type: 'search',
    class: 'rw-search',
    placeholder: t('ui.recipe.searchOps'),
    'aria-label': t('ui.recipe.searchOps'),
    'aria-keyshortcuts': '/',
    autocomplete: 'off',
    spellcheck: false,
  });
  const opList = h('div', { class: 'rw-oplist' });
  const stepList = h('ol', { class: 'rw-steps', 'aria-label': t('ui.recipe.recipe') });
  const recipeEmpty = h('p', { class: 'empty rw-empty' }, t('ui.recipe.empty'));
  const recipeCol = h(
    'section',
    { class: 'rw-col rw-col-recipe', 'aria-label': t('ui.recipe.recipe') },
    h('h2', { class: 'rw-col-title' }, t('ui.recipe.recipe')),
    recipeEmpty,
    stepList,
    h('p', { class: 'fine rw-keys' }, t('ui.recipe.keys')),
  );
  const dnd = createRecipeDnd({
    list: stepList,
    zone: recipeCol,
    onDrop: (source: DragSource, index: number) => {
      if (source.kind === 'op') addStep(source.id, index);
      else moveStep(source.index, index > source.index ? index - 1 : index);
    },
  });
  const inputArea = h('textarea', {
    class: 'rw-input',
    spellcheck: false,
    'aria-label': t('ui.recipe.input'),
    placeholder: t('ui.recipe.inputPlaceholder'),
  });
  const inputMeta = h('span', { class: 'fine' });
  const inputErr = h('p', { class: 'note note-error', hidden: true });
  const fileBadge = h('div', { class: 'rw-file', hidden: true });
  const fileInput = h('input', { type: 'file', hidden: true });
  const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const outHead = h('span', { class: 'out-label' });
  const outMeta = h('span', { class: 'fine' });
  const outBody = h('div', { class: 'rw-outbody' });
  const showFinal = h(
    'button',
    { type: 'button', class: 'btn', hidden: true },
    t('ui.recipe.showFinal'),
  );
  const viewText = h('button', { type: 'button', 'aria-pressed': 'true' }, t('ui.recipe.viewText'));
  const viewHex = h('button', { type: 'button', 'aria-pressed': 'false' }, t('ui.recipe.viewHex'));
  const modeText = h('button', { type: 'button', 'aria-pressed': 'true' }, t('ui.recipe.modeText'));
  const modeHex = h('button', { type: 'button', 'aria-pressed': 'false' }, t('ui.recipe.modeHex'));
  const dialog = h('dialog', { class: 'rw-dialog', 'aria-labelledby': 'rw-dialog-title' });

  /** Status badge of each step card, updated in place after a bake. */
  let badges: HTMLElement[] = [];
  let errors: HTMLElement[] = [];
  let inspectBtns: HTMLButtonElement[] = [];

  // ------------------------------------------------------------ baking

  let bakeToken = 0;
  async function bakeNow(): Promise<void> {
    const token = ++bakeToken;
    const input = inputBytes();
    inputErr.hidden = !inputError;
    inputErr.textContent = inputError;
    inputMeta.textContent = file
      ? ''
      : t('ui.recipe.inputSize', { size: formatSize(input.length) });
    setStatus('baking');
    try {
      const r = await baker.bake(recipe, input, approvedIds());
      if (token !== bakeToken) return;
      result = r;
      if (inspect !== null && inspect >= recipe.steps.length) inspect = null;
      setStatus('done');
      paintSteps();
      paintOutput();
    } catch (e) {
      if (e instanceof BakeCancelled || token !== bakeToken) return;
      result = null;
      setStatus('crash', e instanceof Error ? e.message : String(e));
      paintOutput();
    }
  }
  const bakeSoon = debounce(() => void bakeNow(), BAKE_DELAY_MS);

  function setStatus(state: 'baking' | 'done' | 'crash', detail = ''): void {
    const n = recipe.steps.length;
    const steps = t('ui.recipe.stepCount', { count: n });
    status.dataset['state'] = state;
    if (state === 'baking') status.textContent = `${steps} · ${t('ui.recipe.baking')}`;
    else if (state === 'crash') status.textContent = `${steps} · ${detail}`;
    else if (result && result.failedAt >= 0) {
      status.dataset['state'] = 'error';
      status.textContent = `${steps} · ${t('ui.recipe.failedAt', { step: result.failedAt + 1 })}`;
    } else status.textContent = `${steps} · ${t('ui.recipe.baked', { ms: result?.ms ?? 0 })}`;
  }

  /** Mirror the recipe (and a small text input) in the address bar: it is the share link. */
  function syncUrl(): void {
    const input = file ? null : inputBytes();
    const hash =
      recipe.steps.length || (input && input.length)
        ? `#/recipe/${encodeUrlPayload(recipe, input && input.length <= LIMITS.urlInput ? input : undefined)}`
        : '#/recipe';
    if (location.hash !== hash) history.replaceState(null, '', hash);
  }

  /** Something changed: update the link and bake (structure changes redraw the steps first). */
  function changed(structure: boolean): void {
    if (structure) renderSteps();
    renderReview();
    syncUrl();
    bakeSoon();
  }

  // ------------------------------------------------------------ operations column

  function allOps(): { op: AnyOp; def?: CustomOpDef }[] {
    const custom = [...library];
    for (const d of recipe.custom) if (!custom.some((c) => c.id === d.id)) custom.push(d);
    return [
      ...BUILTIN_OPS.map((op) => ({ op })),
      ...custom.map((def) => ({ op: opFor(def.id)!, def })),
    ];
  }

  /** The best match of the search, added by Enter. */
  let bestOp: string | null = null;

  function renderOps(): void {
    clear(opList);
    const q = opSearch.value.trim().toLowerCase();
    // Best first: exact name, name prefix, name contains, then id / description.
    const rank = (op: AnyOp): number => {
      if (!q) return 0;
      const name = op.name.toLowerCase();
      if (name === q) return 0;
      if (name.startsWith(q)) return 1;
      if (name.includes(q)) return 2;
      if (op.id.includes(q)) return 3;
      return op.description.toLowerCase().includes(q) ? 4 : -1;
    };
    const ops = allOps()
      .map((x) => ({ ...x, rank: rank(x.op) }))
      .filter((x) => x.rank >= 0)
      .sort((a, b) => a.rank - b.rank);
    bestOp = ops[0]?.op.id ?? null;
    for (const cat of OP_CATEGORIES) {
      const inCat = ops.filter((x) => x.op.category === cat);
      if (!inCat.length && !(cat === 'custom' && !q)) continue;
      opList.append(
        h(
          'section',
          { class: 'rw-opcat' },
          h('h3', null, categoryLabel(cat)),
          h(
            'ul',
            null,
            ...inCat.map(({ op, def }) =>
              h(
                'li',
                { class: 'rw-op' },
                h(
                  'span',
                  {
                    class: 'rw-grip',
                    'aria-hidden': 'true',
                    onpointerdown: (ev: PointerEvent) =>
                      dnd.begin(ev, { kind: 'op', id: op.id }, op.name),
                  },
                  '⋮⋮',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'rw-op-add',
                    title: op.description,
                    'data-op': op.id,
                    onclick: () => {
                      if (!dnd.swallowClick()) addStep(op.id);
                    },
                    // A mouse drags from the whole row; touch keeps the row for scrolling and
                    // drags from the handle.
                    onpointerdown: (ev: PointerEvent) => {
                      if (ev.pointerType === 'mouse')
                        dnd.begin(ev, { kind: 'op', id: op.id }, op.name);
                    },
                    onkeydown: (ev: KeyboardEvent) => moveInList(ev),
                  },
                  h('span', { class: 'rw-op-name' }, op.name),
                  def && def.group ? h('small', null, def.group) : null,
                ),
                def
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn rw-op-edit',
                        'aria-label': t('ui.recipe.editOp', { name: op.name }),
                        onclick: () => openEditor(def),
                      },
                      t('ui.recipe.edit'),
                    )
                  : null,
              ),
            ),
          ),
          cat === 'custom'
            ? h(
                'button',
                { type: 'button', class: 'btn rw-new-op', onclick: () => openEditor(null) },
                t('ui.recipe.newOp'),
              )
            : null,
        ),
      );
    }
    if (!ops.length) opList.append(h('p', { class: 'empty' }, t('ui.recipe.noOps')));
  }

  function categoryLabel(cat: OpCategory): string {
    return t(`ui.recipe.cat.${cat}`);
  }

  /** Arrow keys walk the operation buttons; Escape goes back to the search box. */
  function moveInList(ev: KeyboardEvent): void {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Escape') return;
    ev.preventDefault();
    if (ev.key === 'Escape') return opSearch.focus();
    const buttons = [...opList.querySelectorAll<HTMLButtonElement>('.rw-op-add')];
    const i = buttons.indexOf(ev.target as HTMLButtonElement);
    const next = buttons[i + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (next) next.focus();
    else if (ev.key === 'ArrowUp') opSearch.focus();
  }

  opSearch.addEventListener('input', renderOps);
  opSearch.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      opList.querySelector<HTMLButtonElement>('.rw-op-add')?.focus();
    } else if (ev.key === 'Enter') {
      if (bestOp) addStep(bestOp);
    } else if (ev.key === 'Escape') {
      opSearch.value = '';
      renderOps();
    }
  });

  // ------------------------------------------------------------ recipe column

  function addStep(opId: string, at = recipe.steps.length): void {
    const op = opFor(opId);
    if (!op) return;
    const def = library.find((d) => d.id === opId);
    if (def && !recipe.custom.some((d) => d.id === opId)) recipe.custom.push(def);
    recipe.steps.splice(at, 0, { op: opId, params: normalizeParams(op.params, {}) });
    changed(true);
  }

  function moveStep(from: number, to: number): void {
    if (to < 0 || to >= recipe.steps.length || from === to) return;
    const [s] = recipe.steps.splice(from, 1);
    recipe.steps.splice(to, 0, s!);
    if (inspect !== null) inspect = inspect === from ? to : inspect;
    changed(true);
    focusStep(to);
  }

  function removeStep(i: number): void {
    recipe.steps.splice(i, 1);
    // Custom ops no step uses any more leave the recipe (they stay in the library).
    recipe.custom = recipe.custom.filter((d) => recipe.steps.some((s) => s.op === d.id));
    if (inspect === i) inspect = null;
    else if (inspect !== null && inspect > i) inspect--;
    changed(true);
    focusStep(Math.min(i, recipe.steps.length - 1));
  }

  function focusStep(i: number): void {
    stepList.querySelectorAll<HTMLElement>('.rw-step')[i]?.focus();
  }

  function renderSteps(): void {
    clear(stepList);
    badges = [];
    errors = [];
    inspectBtns = [];
    recipeEmpty.hidden = recipe.steps.length > 0;
    recipe.steps.forEach((step, i) => stepList.append(stepCard(step, i)));
    paintSteps();
  }

  function stepCard(step: RecipeStep, i: number): HTMLElement {
    const op = opFor(step.op);
    const badge = h('span', { class: 'rw-badge' });
    const err = h('p', { class: 'rw-step-error', role: 'alert', hidden: true });
    const inspectBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn rw-icon',
        'aria-pressed': String(inspect === i),
        title: t('ui.recipe.inspect'),
        onclick: () => {
          inspect = inspect === i ? null : i;
          paintSteps();
          paintOutput();
        },
      },
      t('ui.recipe.inspectShort'),
    );
    badges[i] = badge;
    errors[i] = err;
    inspectBtns[i] = inspectBtn;
    const tool = (
      label: string,
      title: string,
      onclick: () => void,
      extra: Record<string, unknown> = {},
    ) =>
      h(
        'button',
        { type: 'button', class: 'btn rw-icon', title, 'aria-label': title, onclick, ...extra },
        label,
      );

    const card = h(
      'li',
      {
        class: `rw-step${step.disabled ? ' is-disabled' : ''}${op?.custom ? ' is-custom' : ''}`,
        tabindex: '0',
        'aria-label': `${i + 1}. ${op?.name ?? step.op}`,
        'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown Delete D I',
        onkeydown: (ev: KeyboardEvent) => {
          if (ev.target !== card) return;
          if (ev.altKey && ev.key === 'ArrowUp') moveStep(i, i - 1);
          else if (ev.altKey && ev.key === 'ArrowDown') moveStep(i, i + 1);
          else if (ev.key === 'Delete' || ev.key === 'Backspace') removeStep(i);
          else if (ev.key === 'd' || ev.key === 'D') toggleDisabled(i);
          else if (ev.key === 'i' || ev.key === 'I') inspectBtn.click();
          else return;
          ev.preventDefault();
        },
      },
      h(
        'div',
        {
          class: 'rw-step-head',
          // The handle drags with any pointer; a mouse can also take the card by its title bar.
          onpointerdown: (ev: PointerEvent) => {
            const target = ev.target as HTMLElement;
            const onGrip = !!target.closest('.rw-grip');
            if (!onGrip && (ev.pointerType !== 'mouse' || target.closest('button, input, select')))
              return;
            dnd.begin(ev, { kind: 'step', index: i }, op?.name ?? step.op);
          },
        },
        h('span', { class: 'rw-grip', 'aria-hidden': 'true' }, '⋮⋮'),
        h('span', { class: 'rw-step-num' }, String(i + 1)),
        h('span', { class: 'rw-step-name' }, op?.name ?? step.op),
        badge,
        h(
          'span',
          { class: 'rw-step-tools' },
          inspectBtn,
          tool(
            step.disabled ? t('ui.recipe.enableShort') : t('ui.recipe.disableShort'),
            step.disabled ? t('ui.recipe.enable') : t('ui.recipe.disable'),
            () => toggleDisabled(i),
            { 'aria-pressed': String(!!step.disabled) },
          ),
          tool(t('ui.recipe.duplicateShort'), t('ui.recipe.duplicate'), () => {
            recipe.steps.splice(i + 1, 0, { ...step, params: { ...step.params } });
            changed(true);
            focusStep(i + 1);
          }),
          tool('↑', t('ui.recipe.moveUp'), () => moveStep(i, i - 1), { disabled: i === 0 }),
          tool('↓', t('ui.recipe.moveDown'), () => moveStep(i, i + 1), {
            disabled: i === recipe.steps.length - 1,
          }),
          tool('×', t('ui.recipe.remove'), () => removeStep(i)),
        ),
      ),
      op
        ? paramFields(op, step)
        : h('p', { class: 'note note-error' }, t('ui.recipe.unknownOp', { id: step.op })),
      err,
    );
    return card;
  }

  function toggleDisabled(i: number): void {
    const s = recipe.steps[i];
    if (!s) return;
    if (s.disabled) delete s.disabled;
    else s.disabled = true;
    changed(true);
    focusStep(i);
  }

  function paramFields(op: AnyOp, step: RecipeStep): HTMLElement | null {
    const entries = Object.entries(op.params);
    if (!entries.length) return null;
    step.params = normalizeParams(op.params, step.params);
    const set = (key: string, v: ParamValue) => {
      step.params[key] = v;
      changed(false);
    };
    return h(
      'div',
      { class: 'rw-params' },
      ...entries.map(([key, spec]) => paramField(key, spec, step.params[key]!, set)),
    );
  }

  function paramField(
    key: string,
    spec: ParamSpec,
    value: ParamValue,
    set: (key: string, v: ParamValue) => void,
  ): HTMLElement {
    const label = h('span', { class: 'rw-param-label' }, spec.label);
    switch (spec.type) {
      case 'bool':
        return h(
          'label',
          { class: 'rw-param rw-param-bool' },
          h('input', {
            type: 'checkbox',
            checked: value === true,
            onchange: (ev: Event) => set(key, (ev.target as HTMLInputElement).checked),
          }),
          label,
        );
      case 'select':
        return h(
          'label',
          { class: 'rw-param' },
          label,
          h(
            'select',
            { onchange: (ev: Event) => set(key, (ev.target as HTMLSelectElement).value) },
            ...spec.choices.map((c) => h('option', { value: c, selected: c === value }, c)),
          ),
        );
      case 'number':
        return h(
          'label',
          { class: 'rw-param' },
          label,
          h('input', {
            type: 'number',
            class: 'num',
            value: String(value),
            min: spec.min,
            max: spec.max,
            oninput: (ev: Event) => {
              const n = (ev.target as HTMLInputElement).valueAsNumber;
              if (Number.isFinite(n)) set(key, n);
            },
          }),
        );
      default:
        return h(
          'label',
          { class: 'rw-param rw-param-text' },
          label,
          h('input', {
            type: 'text',
            value: String(value),
            spellcheck: false,
            autocomplete: 'off',
            oninput: (ev: Event) => set(key, (ev.target as HTMLInputElement).value),
          }),
        );
    }
  }

  /** Status, error and inspect state of every step, from the last bake. */
  function paintSteps(): void {
    recipe.steps.forEach((_, i) => {
      const r = result?.steps[i];
      const badge = badges[i];
      const err = errors[i];
      inspectBtns[i]?.setAttribute('aria-pressed', String(inspect === i));
      stepList.children[i]?.classList.toggle('is-inspected', inspect === i);
      if (!badge || !err) return;
      badge.dataset['status'] = r?.status ?? 'pending';
      badge.textContent = !r
        ? ''
        : r.status === 'ok'
          ? `${formatSize(r.length)} · ${r.ms} ms`
          : t(`ui.recipe.status.${r.status}`);
      err.hidden = r?.status !== 'error';
      err.textContent = r?.status === 'error' ? r.error : '';
    });
  }

  // ------------------------------------------------------------ review banner

  function renderReview(): void {
    clear(review);
    const pending = pendingReview();
    if (!pending.length) return;
    review.append(
      h(
        'div',
        { class: 'note note-warn rw-review-box', role: 'alert' },
        h('p', null, h('strong', null, t('ui.recipe.reviewTitle'))),
        h('p', null, t('ui.recipe.reviewBody', { seconds: CUSTOM_TIMEOUT_MS / 1000 })),
        ...pending.map((d) =>
          h(
            'details',
            { class: 'rw-review-op' },
            h('summary', null, d.name),
            d.params.length
              ? h('p', { class: 'fine' }, d.params.map((p) => `${p.key}: ${p.type}`).join(' · '))
              : null,
            h('pre', { class: 'rw-code' }, d.code),
          ),
        ),
        h(
          'div',
          { class: 'action-row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-run rw-approve',
              onclick: () => {
                for (const d of pending) library = [...library.filter((l) => l.id !== d.id), d];
                saveLibrary(library);
                renderOps();
                changed(false);
              },
            },
            t('ui.recipe.approve'),
          ),
        ),
      ),
    );
  }

  // ------------------------------------------------------------ input

  function setMode(m: InputMode): void {
    if (m === inputMode) return;
    const bytes = inputBytes();
    if (!inputError) inputText = m === 'hex' ? toHex(bytes, ' ') : utf8Decode(bytes);
    inputMode = m;
    inputArea.value = inputText;
    modeText.setAttribute('aria-pressed', String(m === 'text'));
    modeHex.setAttribute('aria-pressed', String(m === 'hex'));
    changed(false);
  }
  modeText.addEventListener('click', () => setMode('text'));
  modeHex.addEventListener('click', () => setMode('hex'));

  inputArea.addEventListener('input', () => {
    inputText = inputArea.value;
    changed(false);
  });

  async function useFile(f: File): Promise<void> {
    file = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
    paintFile();
    changed(false);
  }
  function paintFile(): void {
    clear(fileBadge);
    fileBadge.hidden = !file;
    inputArea.hidden = !!file;
    if (!file) return;
    fileBadge.append(
      h('span', null, `${file.name} · ${formatSize(file.bytes.length)}`),
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: () => {
            file = null;
            paintFile();
            changed(false);
          },
        },
        t('ui.recipe.closeFile'),
      ),
    );
  }
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) void useFile(f);
    fileInput.value = '';
  });

  // ------------------------------------------------------------ output

  function shown(): { bytes: Uint8Array; length: number; text: boolean; label: string } | null {
    if (!result) return null;
    if (inspect !== null) {
      const s = result.steps[inspect];
      const op = recipe.steps[inspect] && opFor(recipe.steps[inspect]!.op);
      const label = t('ui.recipe.outputOfStep', { step: inspect + 1, name: op?.name ?? '' });
      if (!s || !s.output) return { bytes: new Uint8Array(), length: 0, text: false, label };
      return { bytes: s.output, length: s.length, text: s.text, label };
    }
    return {
      bytes: result.output,
      length: result.output.length,
      text: result.outputIsText,
      label: t('ui.recipe.output'),
    };
  }

  function paintOutput(): void {
    clear(outBody);
    const o = shown();
    showFinal.hidden = inspect === null;
    if (!o) {
      outHead.textContent = t('ui.recipe.output');
      outMeta.textContent = '';
      return;
    }
    outHead.textContent = o.label;
    if (inspect !== null) {
      const s = result?.steps[inspect];
      if (s && s.status !== 'ok') {
        outMeta.textContent = '';
        outBody.append(
          h(
            'p',
            { class: 'empty' },
            t(`ui.recipe.noOutput.${s.status === 'error' ? 'error' : s.status}`),
          ),
        );
        return;
      }
    }
    if (!viewChosen) {
      view = o.text || (isValidUtf8(o.bytes) && printableRatio(o.bytes) > 0.9) ? 'text' : 'hex';
      paintView();
    }
    outMeta.textContent = formatSize(o.length);
    if (o.length > o.bytes.length) {
      outBody.append(
        h(
          'p',
          { class: 'note note-info' },
          t('ui.recipe.cut', { shown: formatSize(o.bytes.length) }),
        ),
      );
    }
    if (!o.bytes.length) {
      outBody.append(h('p', { class: 'empty' }, t('ui.recipe.emptyOutput')));
      return;
    }
    if (view === 'hex') {
      outBody.append(hexView(o.bytes));
      return;
    }
    const s = utf8Decode(o.bytes);
    outBody.append(
      h(
        'pre',
        { class: 'out-pre rw-out-text' },
        s.length > TEXT_VIEW_MAX ? s.slice(0, TEXT_VIEW_MAX) : s,
      ),
    );
    if (s.length > TEXT_VIEW_MAX) {
      outBody.append(
        h('p', { class: 'note note-info' }, t('ui.recipe.textCut', { count: TEXT_VIEW_MAX })),
      );
    }
  }

  function paintView(): void {
    viewText.setAttribute('aria-pressed', String(view === 'text'));
    viewHex.setAttribute('aria-pressed', String(view === 'hex'));
  }
  const pickView = (v: View) => {
    view = v;
    viewChosen = true;
    paintView();
    paintOutput();
  };
  viewText.addEventListener('click', () => pickView('text'));
  viewHex.addEventListener('click', () => pickView('hex'));
  showFinal.addEventListener('click', () => {
    inspect = null;
    paintSteps();
    paintOutput();
  });

  const copyBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        const o = shown();
        if (o) void copyText(view === 'hex' ? toHex(o.bytes, ' ') : utf8Decode(o.bytes), copyBtn);
      },
    },
    t('ui.recipe.copy'),
  );
  const downloadBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        const o = shown();
        if (o) downloadBytes(o.bytes, o.text ? 'output.txt' : 'output.bin');
      },
    },
    t('ui.recipe.download'),
  );
  const toInputBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      title: t('ui.recipe.toInputHint'),
      onclick: () => {
        const o = shown();
        if (!o) return;
        file = null;
        paintFile();
        if (isValidUtf8(o.bytes)) {
          inputMode = 'text';
          inputText = utf8Decode(o.bytes);
        } else {
          inputMode = 'hex';
          inputText = toHex(o.bytes, ' ');
        }
        inputArea.value = inputText;
        modeText.setAttribute('aria-pressed', String(inputMode === 'text'));
        modeHex.setAttribute('aria-pressed', String(inputMode === 'hex'));
        changed(false);
      },
    },
    t('ui.recipe.toInput'),
  );

  // ------------------------------------------------------------ header actions

  const shareBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        syncUrl();
        void copyText(location.href, shareBtn);
      },
    },
    t('ui.recipe.share'),
  );
  const exportBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => downloadBytes(utf8Encode(exportJson(recipe)), 'recipe.json'),
    },
    t('ui.recipe.export'),
  );
  const importBtn = h(
    'button',
    { type: 'button', class: 'btn', onclick: () => importInput.click() },
    t('ui.recipe.import'),
  );
  importInput.addEventListener('change', async () => {
    const f = importInput.files?.[0];
    importInput.value = '';
    if (!f) return;
    try {
      recipe = importJson(await f.text());
      inspect = null;
      showLoadNote('');
      changed(true);
      renderOps();
    } catch (e) {
      showLoadNote(
        t('ui.recipe.importFailed', { reason: e instanceof Error ? e.message : String(e) }),
      );
    }
  });
  const clearBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        recipe = { steps: [], custom: [] };
        inspect = null;
        changed(true);
      },
    },
    t('ui.recipe.clear'),
  );

  function showLoadNote(msg: string): void {
    clear(loadNote);
    if (msg) loadNote.append(h('p', { class: 'note note-error', role: 'alert' }, msg));
  }

  // ------------------------------------------------------------ custom op editor

  function openEditor(existing: CustomOpDef | null): void {
    clear(dialog);
    const name = h('input', {
      type: 'text',
      value: existing?.name ?? '',
      required: true,
      maxlength: 80,
    });
    const group = h('input', { type: 'text', value: existing?.group ?? '', maxlength: 40 });
    const code = h('textarea', { class: 'rw-code-edit', spellcheck: false, rows: 12 });
    code.value = existing?.code ?? CODE_TEMPLATE;
    const params = h('div', { class: 'rw-pdefs' });
    const problems = h('div', { 'aria-live': 'polite' });
    const rows: {
      key: HTMLInputElement;
      type: HTMLSelectElement;
      def: HTMLInputElement;
      choices: HTMLInputElement;
    }[] = [];

    const addRow = (p?: CustomParam) => {
      const key = h('input', {
        type: 'text',
        value: p?.key ?? '',
        placeholder: 'key',
        'aria-label': t('ui.recipe.paramKey'),
      });
      const type = h(
        'select',
        { 'aria-label': t('ui.recipe.paramType') },
        ...(['text', 'number', 'bool', 'select'] as CustomParamType[]).map((x) =>
          h('option', { value: x, selected: p?.type === x }, t(`ui.recipe.ptype.${x}`)),
        ),
      );
      const def = h('input', {
        type: 'text',
        value: p?.default ?? '',
        'aria-label': t('ui.recipe.paramDefault'),
        placeholder: t('ui.recipe.paramDefault'),
      });
      const choices = h('input', {
        type: 'text',
        value: p?.choices?.join(', ') ?? '',
        'aria-label': t('ui.recipe.paramChoices'),
        placeholder: t('ui.recipe.paramChoices'),
      });
      const row = { key, type, def, choices };
      rows.push(row);
      const line = h(
        'div',
        { class: 'rw-pdef' },
        key,
        type,
        def,
        choices,
        h(
          'button',
          {
            type: 'button',
            class: 'btn rw-icon',
            'aria-label': t('ui.recipe.remove'),
            onclick: () => {
              rows.splice(rows.indexOf(row), 1);
              line.remove();
            },
          },
          '×',
        ),
      );
      params.append(line);
    };
    for (const p of existing?.params ?? []) addRow(p);

    const read = (): CustomOpDef => ({
      id: existing?.id ?? customId(name.value.trim()),
      name: name.value.trim(),
      group: group.value.trim(),
      code: code.value,
      params: rows.map((r) => {
        const type = r.type.value as CustomParamType;
        const p: CustomParam = { key: r.key.value.trim(), type, default: r.def.value };
        if (type === 'select')
          p.choices = r.choices.value
            .split(',')
            .map((c) => c.trim())
            .filter(Boolean);
        return p;
      }),
    });

    const save = () => {
      const def = read();
      const issues = checkCustomOp(def);
      if (!existing && library.some((l) => l.id === def.id)) issues.push(t('ui.recipe.nameTaken'));
      clear(problems);
      if (issues.length) {
        problems.append(h('p', { class: 'note note-error' }, issues.join(' · ')));
        return;
      }
      library = [...library.filter((l) => l.id !== def.id), def];
      saveLibrary(library);
      // A recipe step using this op now runs the new version.
      recipe.custom = recipe.custom.map((d) => (d.id === def.id ? def : d));
      dialog.close();
      renderOps();
      if (!existing) addStep(def.id);
      else changed(true);
    };

    dialog.append(
      h(
        'form',
        {
          method: 'dialog',
          class: 'rw-editor',
          onsubmit: (ev: Event) => {
            ev.preventDefault();
            save();
          },
        },
        h(
          'h2',
          { id: 'rw-dialog-title' },
          existing ? t('ui.recipe.editTitle') : t('ui.recipe.newTitle'),
        ),
        h(
          'p',
          { class: 'note note-info' },
          t('ui.recipe.sandboxNote', { seconds: CUSTOM_TIMEOUT_MS / 1000 }),
        ),
        h('label', { class: 'rw-field' }, h('span', null, t('ui.recipe.opName')), name),
        h('label', { class: 'rw-field' }, h('span', null, t('ui.recipe.opGroup')), group),
        h('div', { class: 'rw-field' }, h('span', null, t('ui.recipe.params')), params),
        h(
          'button',
          { type: 'button', class: 'btn', onclick: () => addRow() },
          t('ui.recipe.addParam'),
        ),
        h('label', { class: 'rw-field' }, h('span', null, t('ui.recipe.code')), code),
        problems,
        h(
          'div',
          { class: 'action-row' },
          h('button', { type: 'submit', class: 'btn btn-run' }, t('ui.recipe.save')),
          h(
            'button',
            { type: 'button', class: 'btn', onclick: () => dialog.close() },
            t('ui.recipe.cancel'),
          ),
          existing
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn rw-danger',
                  onclick: () => {
                    library = library.filter((l) => l.id !== existing.id);
                    saveLibrary(library);
                    dialog.close();
                    renderOps();
                  },
                },
                t('ui.recipe.deleteOp'),
              )
            : null,
        ),
      ),
    );
    dialog.showModal();
    name.focus();
  }

  // ------------------------------------------------------------ layout

  const ws = h(
    'section',
    { class: 'rw' },
    h(
      'header',
      { class: 'rw-head' },
      h('h1', { class: 'rw-title' }, t('ui.recipe.title')),
      status,
      h('div', { class: 'rw-actions' }, shareBtn, exportBtn, importBtn, clearBtn),
    ),
    loadNote,
    review,
    h(
      'div',
      { class: 'rw-cols' },
      h(
        'aside',
        { class: 'rw-col rw-col-ops', 'aria-label': t('ui.recipe.operations') },
        h('h2', { class: 'rw-col-title' }, t('ui.recipe.operations')),
        opSearch,
        opList,
      ),
      recipeCol,
      h(
        'section',
        { class: 'rw-col rw-col-io' },
        h(
          'div',
          { class: 'rw-pane rw-pane-in' },
          h(
            'div',
            { class: 'out-head' },
            h('h2', { class: 'out-label' }, t('ui.recipe.input')),
            inputMeta,
            h(
              'span',
              { class: 'rw-pane-tools' },
              h(
                'span',
                { class: 'seg seg-sm', role: 'group', 'aria-label': t('ui.recipe.inputFormat') },
                modeText,
                modeHex,
              ),
              h(
                'button',
                { type: 'button', class: 'btn', onclick: () => fileInput.click() },
                t('ui.recipe.openFile'),
              ),
            ),
          ),
          inputArea,
          fileBadge,
          inputErr,
          fileInput,
        ),
        h(
          'div',
          { class: 'rw-pane rw-pane-out', 'aria-live': 'polite' },
          h(
            'div',
            { class: 'out-head' },
            outHead,
            outMeta,
            h(
              'span',
              { class: 'rw-pane-tools' },
              showFinal,
              h(
                'span',
                { class: 'seg seg-sm', role: 'group', 'aria-label': t('ui.recipe.view') },
                viewText,
                viewHex,
              ),
              copyBtn,
              downloadBtn,
              toInputBtn,
            ),
          ),
          outBody,
        ),
      ),
    ),
    importInput,
    dialog,
  );

  // Drop a file anywhere on the workshop to use it as the input.
  const onDragOver = (ev: DragEvent) => {
    if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault();
  };
  const onDrop = (ev: DragEvent) => {
    const f = ev.dataTransfer?.files[0];
    if (!f) return;
    ev.preventDefault();
    void useFile(f);
  };
  ws.addEventListener('dragover', onDragOver);
  ws.addEventListener('drop', onDrop);

  // Shortcuts: "/" searches the operations (instead of the tools), Ctrl/⌘+Enter bakes now.
  const onKey = (ev: KeyboardEvent) => {
    const typing = (ev.target as HTMLElement).closest('input, textarea, select, [contenteditable]');
    if (ev.key === '/' && !typing && !dialog.open) {
      ev.preventDefault();
      ev.stopPropagation();
      opSearch.focus();
      opSearch.select();
    } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      void bakeNow();
    }
  };
  window.addEventListener('keydown', onKey, true);

  main.append(ws);
  inputArea.value = inputText;
  modeText.setAttribute('aria-pressed', String(inputMode === 'text'));
  modeHex.setAttribute('aria-pressed', String(inputMode === 'hex'));
  if (loadError) showLoadNote(t('ui.recipe.linkFailed', { reason: loadError }));
  renderOps();
  renderSteps();
  renderReview();
  void bakeNow();

  return () => {
    dnd.dispose();
    baker.dispose();
    window.removeEventListener('keydown', onKey, true);
    if (dialog.open) dialog.close();
  };
}
