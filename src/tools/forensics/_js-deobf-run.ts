/**
 * Runs a pasted script in the sandbox and brings back plain text.
 *
 * In a browser, three walls: a null-origin iframe (public/js-sandbox.html, sandbox="allow-scripts"
 * without allow-same-origin) whose CSP has no network destination at all, a fresh blob: worker
 * started by that frame (same opaque origin, same CSP; no DOM), and inside it the recording prelude
 * of _js-deobf-hooks.ts. The page drives it (an iframe needs the page): the tool's worker asks the
 * page through the page bridge (core/page-bridge.ts). The worker is killed from the page, whose
 * event loop is free, once the time limit is over; the frame kills it too, at its own hard limit.
 * In Node (the unit tests and the examples run there): the same prelude inside a `vm` context,
 * with the vm's own timeout.
 *
 * What the sandbox says is untrusted: every message is checked, every string cut to a size, and
 * the result is rebuilt as new plain objects. Nothing from the sandbox is ever called or run.
 */
import { pageCaller } from '../../core/page-bridge';
import { COMPILE_TYPES, installSandbox } from './_js-deobf-hooks';
import type { HookCall, HookEvent, HookLayer, HookOptions, HookSnapshot } from './_js-deobf-hooks';
import { workerMain } from './_js-deobf-worker-main';

export interface SandboxRunOptions {
  /** Hard limit for the script, in milliseconds. */
  timeoutMs: number;
  /** How long timers and promises of the script may still fire after it returned. */
  graceMs?: number;
  /** Spy mode, CryptoJS stand-in and the page around the script. */
  hook?: SandboxHookOptions;
}

export type SandboxHookOptions = Pick<HookOptions, 'spyMode' | 'cryptoShim' | 'page'>;

export interface SandboxResult {
  layers: HookLayer[];
  events: HookEvent[];
  calls: HookCall[];
  finalCode: string;
  dropped: number;
  scriptError: string;
  warnings: string[];
  timedOut: boolean;
  /** Milliseconds from the start of the script to the result. */
  ms: number;
  /** Why there is no result (the worker could not start, or died); '' otherwise. */
  failure: string;
  /** The script's completion value when it was a string (see HookSnapshot.result). */
  result: string;
}

/** The sizes a result is held to, whatever the sandbox sends. */
export const LIMITS = {
  text: 100_200,
  layers: 400,
  events: 500,
  calls: 500,
  args: 8,
  warnings: 50,
  type: 40,
  name: 120,
  /** A completion value (a custom recipe operation's output, hex-encoded: 8 MiB of bytes). */
  result: 16_777_218,
} as const;

const START_TIMEOUT_MS = 10_000;
/** Messages one run may send (layers, updates, events, calls are each capped far below this). */
const MAX_MESSAGES = 5000;
/** Timers of the script that fire within this long after it returned are kept. */
const GRACE_MS = 50;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown, max: number = LIMITS.text): string =>
  typeof v === 'string' ? (v.length > max ? v.slice(0, max) : v) : '';

function cleanLayer(v: unknown): HookLayer | null {
  if (!isRecord(v)) return null;
  return {
    type: text(v['type'], LIMITS.type),
    input: text(v['input']),
    output: text(v['output']),
    error: text(v['error']),
  };
}

function cleanEvent(v: unknown): HookEvent | null {
  if (!isRecord(v)) return null;
  const kind = v['kind'];
  if (kind !== 'sink' && kind !== 'dialog' && kind !== 'console') return null;
  return { kind, name: text(v['name'], LIMITS.type), detail: text(v['detail']) };
}

function cleanCall(v: unknown): HookCall | null {
  if (!isRecord(v)) return null;
  const args = Array.isArray(v['args'])
    ? v['args'].slice(0, LIMITS.args).map((a: unknown) => text(a))
    : [];
  return {
    name: text(v['name'], LIMITS.name),
    args,
    ret: text(v['ret']),
    error: text(v['error'], 2000),
    skipped: v['skipped'] === true,
  };
}

function cleanSnapshot(v: unknown): HookSnapshot | null {
  if (!isRecord(v)) return null;
  const layers: HookLayer[] = [];
  if (Array.isArray(v['layers'])) {
    for (const l of v['layers'].slice(0, LIMITS.layers)) {
      const c = cleanLayer(l);
      if (c) layers.push(c);
    }
  }
  const events: HookEvent[] = [];
  if (Array.isArray(v['events'])) {
    for (const e of v['events'].slice(0, LIMITS.events)) {
      const c = cleanEvent(e);
      if (c) events.push(c);
    }
  }
  const calls: HookCall[] = [];
  if (Array.isArray(v['calls'])) {
    for (const c of v['calls'].slice(0, LIMITS.calls)) {
      const cc = cleanCall(c);
      if (cc) calls.push(cc);
    }
  }
  const warnings = Array.isArray(v['warnings'])
    ? v['warnings'].slice(0, LIMITS.warnings).map((w) => text(w, 300))
    : [];
  return {
    layers,
    events,
    calls,
    finalCode: text(v['finalCode']),
    dropped: typeof v['dropped'] === 'number' ? Math.max(0, Math.floor(v['dropped'])) : 0,
    scriptError: text(v['scriptError'], 2000),
    warnings,
    result: text(v['result'], LIMITS.result),
  };
}

/** The last code the script compiled, from the layers seen so far. */
export function lastCodeOf(layers: readonly HookLayer[]): string {
  for (let i = layers.length - 1; i >= 0; i--) {
    if (COMPILE_TYPES.includes(layers[i]!.type)) return layers[i]!.input;
  }
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i]!.output) return layers[i]!.output;
  }
  return '';
}

const failure = (why: string, ms = 0): SandboxResult => ({
  layers: [],
  events: [],
  calls: [],
  finalCode: '',
  dropped: 0,
  scriptError: '',
  warnings: [],
  timedOut: false,
  ms,
  failure: why,
  result: '',
});

const nonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** What the run needs of the sandbox worker (the frame stands in for it, see openFrameWorker). */
export interface SandboxWorker {
  postMessage(m: unknown): void;
  terminate(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: { message: string; preventDefault(): void }) => void) | null;
  onmessageerror: (() => void) | null;
}

/** The text of the worker program: the run loop and the prelude, both self-contained functions. */
export const workerProgram = (): string =>
  `'use strict';(${workerMain.toString()})(${installSandbox.toString()});`;

const FRAME_URL = `${import.meta.env.BASE_URL}js-sandbox.html`;
/** Past the time limit, the frame kills its worker by itself after this much more. */
const FRAME_MARGIN_MS = 3000;

/**
 * A sandbox worker inside a fresh null-origin frame: the frame is created hidden, gets the worker
 * program once it is ready, then relays messages both ways. terminate() removes the frame, which
 * takes its worker with it.
 */
export function openFrameWorker(limitMs: number, signal?: AbortSignal): SandboxWorker {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.hidden = true;
  frame.src = FRAME_URL;
  let gone = false;
  const w: SandboxWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(m: unknown): void {
      if (!gone) frame.contentWindow?.postMessage({ ftf: 'js-sandbox-msg', data: m }, '*');
    },
    terminate(): void {
      if (gone) return;
      gone = true;
      window.removeEventListener('message', onMessage);
      frame.contentWindow?.postMessage({ ftf: 'js-sandbox-kill' }, '*');
      frame.remove();
    },
  };
  const onMessage = (ev: MessageEvent<unknown>): void => {
    if (gone || ev.source !== frame.contentWindow) return;
    const m = ev.data;
    if (!isRecord(m)) return;
    if (m['ftf'] === 'js-sandbox-ready') {
      frame.contentWindow?.postMessage(
        {
          ftf: 'js-sandbox-boot',
          program: workerProgram(),
          hardLimitMs: limitMs + FRAME_MARGIN_MS,
        },
        '*',
      );
    } else if (m['ftf'] === 'js-sandbox-msg') {
      w.onmessage?.({ data: m['data'] });
    } else if (m['ftf'] === 'js-sandbox-error') {
      w.onerror?.({ message: text(m['message'], 300), preventDefault: () => undefined });
    }
  };
  window.addEventListener('message', onMessage);
  signal?.addEventListener('abort', () => w.terminate(), { once: true });
  document.body.append(frame);
  return w;
}

function runInWorker(
  code: string,
  opts: SandboxRunOptions,
  open: () => SandboxWorker,
): Promise<SandboxResult> {
  return new Promise<SandboxResult>((resolve) => {
    let worker: SandboxWorker;
    try {
      worker = open();
    } catch (e) {
      resolve(failure(e instanceof Error ? e.message : String(e)));
      return;
    }
    const secret = nonce();
    const layers: HookLayer[] = [];
    const events: HookEvent[] = [];
    const calls: HookCall[] = [];
    let snapshot: HookSnapshot | null = null;
    let started = 0;
    /** How long the script itself ran, as the worker measured it (the wait after it is not counted). */
    let scriptMs: number | null = null;
    let settled = false;
    let runTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (extra: { timedOut?: boolean; failure?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(runTimer);
      clearTimeout(startTimer);
      worker.terminate();
      const ms = scriptMs ?? (started ? Math.round(performance.now() - started) : 0);
      const snap = snapshot;
      resolve({
        layers: snap ? snap.layers : layers,
        events: snap ? snap.events : events,
        calls: snap ? snap.calls : calls,
        finalCode: snap ? snap.finalCode : lastCodeOf(layers),
        dropped: snap ? snap.dropped : 0,
        scriptError: snap ? snap.scriptError : '',
        warnings: snap ? snap.warnings : [],
        timedOut: extra.timedOut ?? false,
        ms,
        failure: extra.failure ?? '',
        result: snap ? snap.result : '',
      });
    };
    const startTimer = setTimeout(
      () => settle({ failure: 'The sandbox worker did not start.' }),
      START_TIMEOUT_MS,
    );

    let received = 0;
    worker.onmessage = (ev) => {
      const m: unknown = ev.data;
      if (!isRecord(m)) return;
      // A script that floods the channel is stopped: far more than any honest run sends.
      if (++received > MAX_MESSAGES) {
        settle({ failure: 'The script sent too many messages; the sandbox was stopped.' });
        return;
      }
      if (m['kind'] === 'ready') {
        if (started) return; // only the first one counts: the script must not restart the clock
        started = performance.now();
        clearTimeout(startTimer);
        runTimer = setTimeout(() => settle({ timedOut: true }), opts.timeoutMs);
        worker.postMessage({
          nonce: secret,
          code,
          graceMs: opts.graceMs ?? GRACE_MS,
          limitMs: opts.timeoutMs,
          options: opts.hook ?? {},
        });
        return;
      }
      if (m['nonce'] !== secret) return;
      switch (m['t']) {
        case 'layer': {
          const l = cleanLayer(m['layer']);
          if (l && layers.length < LIMITS.layers) layers.push(l);
          break;
        }
        case 'update': {
          const i = m['i'];
          const l = typeof i === 'number' ? layers[i] : undefined;
          if (l) {
            l.output = text(m['output']);
            l.error = text(m['error']);
          }
          break;
        }
        case 'call': {
          const c = cleanCall(m['call']);
          if (c && calls.length < LIMITS.calls) calls.push(c);
          break;
        }
        case 'event': {
          const e = cleanEvent(m['ev']);
          if (e && events.length < LIMITS.events) events.push(e);
          break;
        }
        case 'done': {
          const took = m['ms'];
          if (typeof took === 'number' && took >= 0 && took < 1e7) scriptMs = Math.round(took);
          snapshot = cleanSnapshot(m['snapshot']);
          settle({});
          break;
        }
      }
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      // Once the script runs, what it throws is its own error (the worker handles it). Before
      // that, the worker itself failed to load.
      if (!started) settle({ failure: ev.message || 'The sandbox worker could not load.' });
    };
    worker.onmessageerror = () => settle({ failure: 'The sandbox sent something unreadable.' });
  });
}

/** atob for a bare V8 context, which has none (a worker or a page has its own). */
const VM_ATOB = `
globalThis.atob = function atob(input) {
  var s = String(input).replace(/[\\t\\n\\f\\r ]/g, '');
  if (s.length % 4 === 0) s = s.replace(/==?$/, '');
  if (s.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(s)) throw new Error('InvalidCharacterError');
  var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var out = '', bits = 0, acc = 0;
  for (var i = 0; i < s.length; i++) {
    acc = (acc << 6) | abc.indexOf(s[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  return out;
};
`;

/** The same prelude and script in a Node `vm` context (tests only: a worker does this in a page). */
export async function runInNodeVm(code: string, opts: SandboxRunOptions): Promise<SandboxResult> {
  const moduleName = ['node', 'vm'].join(':');
  const vm = (await import(/* @vite-ignore */ moduleName)) as typeof import('node:vm');
  // A context with no prototype on its global object: `this.constructor` is the context's own.
  const context = vm.createContext(Object.create(null) as object);
  const started = Date.now();
  // One script: the controller never becomes a property of the global, so the script cannot reach it.
  const program = `'use strict';
(function () {
  const stringify = JSON.stringify;
  const control = (${installSandbox.toString()})(globalThis, ${JSON.stringify(opts.hook ?? {})});
  control.run(${JSON.stringify(code)});
  return stringify(control.snapshot());
})()`;
  try {
    vm.runInContext(VM_ATOB, context, { timeout: opts.timeoutMs });
    const json = vm.runInContext(program, context, { timeout: opts.timeoutMs }) as unknown;
    const snap = typeof json === 'string' ? cleanSnapshot(JSON.parse(json) as unknown) : null;
    if (!snap) return failure('The sandbox returned nothing readable.', Date.now() - started);
    return { ...snap, timedOut: false, ms: Date.now() - started, failure: '' };
  } catch (e) {
    const timedOut = isRecord(e) && e['code'] === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    if (timedOut) return { ...failure('', Date.now() - started), timedOut: true };
    return failure(e instanceof Error ? e.message : String(e), Date.now() - started);
  }
}

const inNode = (): boolean =>
  typeof process !== 'undefined' && typeof process.versions?.node === 'string';

/** In the page: the frame sandbox. `signal` removes the frame at once (a run replaced). */
export function runInPage(
  code: string,
  opts: SandboxRunOptions,
  signal?: AbortSignal,
): Promise<SandboxResult> {
  return runInWorker(code, opts, () => openFrameWorker(opts.timeoutMs, signal));
}

/** Hook options as received from another thread: only the known fields, of the right types. */
export function cleanHookOptions(v: unknown): SandboxHookOptions {
  if (!isRecord(v)) return {};
  const out: SandboxHookOptions = {};
  if (v['spyMode'] === 'log' || v['spyMode'] === 'capture') out.spyMode = v['spyMode'];
  if (v['cryptoShim'] === true) out.cryptoShim = true;
  const page = v['page'];
  if (isRecord(page)) {
    out.page = {
      url: text(page['url'], 2000),
      title: text(page['title'], 2000),
      html: text(page['html']),
      text: text(page['text']),
    };
  }
  return out;
}

/** A result that crossed from the page: rebuilt field by field like any sandbox message. */
function cleanResult(v: unknown): SandboxResult {
  if (!isRecord(v)) return failure('The page sent no sandbox result.');
  const snap = cleanSnapshot(v);
  if (!snap) return failure('The page sent no sandbox result.');
  const ms = v['ms'];
  return {
    ...snap,
    timedOut: v['timedOut'] === true,
    ms: typeof ms === 'number' && ms >= 0 && ms < 1e7 ? Math.round(ms) : 0,
    failure: text(v['failure'], 300),
  };
}

const inPage = (): boolean => typeof window !== 'undefined' && typeof document !== 'undefined';

/** Run `code` in the sandbox: the frame in a browser (asked of the page from a worker), vm in Node. */
export async function runSandbox(code: string, opts: SandboxRunOptions): Promise<SandboxResult> {
  if (inPage()) return runInPage(code, opts);
  const call = pageCaller();
  if (call) {
    try {
      return cleanResult(await call('js-sandbox', { code, opts }));
    } catch (e) {
      return failure(e instanceof Error ? e.message : String(e));
    }
  }
  if (inNode()) return runInNodeVm(code, opts);
  return failure('this page cannot start the sandbox frame');
}
