/**
 * The program of the sandbox worker. It is NOT loaded as a module: the page turns
 * `(${workerMain})(${installSandbox})` into text and the sandbox frame (public/js-sandbox.html, a
 * null-origin iframe whose CSP forbids every network destination) starts it as a blob: worker,
 * which inherits that CSP and that opaque origin. So, like installSandbox, this must be ONE
 * self-contained function: no import, no helper from outside, only the globals of the worker.
 *
 * It runs ONE pasted script, once, and is terminated from outside (by the frame, and by the page
 * removing the frame): a script that never ends cannot stop that.
 *
 * Protocol (plain strings and plain objects only; nothing but text ever leaves this worker):
 *   worker -> host  { kind: 'ready' }                                   the program is loaded
 *   host -> worker  { nonce, code, graceMs, limitMs, options }          the script to run
 *   worker -> host  { nonce, t: 'layer' | 'update' | 'event' | 'call', ... }   as the script runs
 *   worker -> host  { nonce, t: 'done', snapshot, ms }                  the script and the wait are over
 * Every message after `ready` carries the nonce the host chose, which the script never sees, so a
 * script that manages to post a message cannot pass for the sandbox.
 */
import type { HookControl, HookEmit, HookOptions, HookSnapshot } from './_js-deobf-hooks';

export type SandboxMessage =
  | { kind: 'ready' }
  | ({ nonce: string } & HookEmit)
  | { nonce: string; t: 'done'; snapshot: HookSnapshot; ms: number };

export interface RunMessage {
  nonce: string;
  code: string;
  /** How long timers and promises of the script may still fire once it has returned. */
  graceMs: number;
  /** The hard limit the host enforces (the wait never takes the script past it). */
  limitMs: number;
  options: Pick<HookOptions, 'spyMode' | 'cryptoShim' | 'page'>;
}

type Install = (g: object, options?: HookOptions) => HookControl;

export function workerMain(install: Install): void {
  'use strict';
  const scope = self as unknown as {
    postMessage(m: unknown): void;
    setTimeout(fn: () => void, ms: number): number;
    addEventListener(type: string, fn: (ev: { preventDefault(): void }) => void): void;
    onmessage: ((ev: { data: RunMessage }) => void) | null;
  };
  // Copies of what this needs after the script has had its chance to replace the globals.
  const nativePost = scope.postMessage.bind(scope) as (m: SandboxMessage) => void;
  const realSetTimeout = scope.setTimeout.bind(scope);
  const now = performance.now.bind(performance);
  const { max, min, round } = Math;

  // What the script throws or rejects is its own business: it is recorded as its error.
  scope.addEventListener('unhandledrejection', (ev) => ev.preventDefault());
  scope.addEventListener('error', (ev) => ev.preventDefault());

  scope.onmessage = (ev) => {
    const { nonce, code, graceMs, limitMs, options } = ev.data;
    scope.onmessage = null;
    if (typeof nonce !== 'string' || typeof code !== 'string') return;
    const emit = (m: HookEmit): void => nativePost({ nonce, ...m });
    const opts = options !== null && typeof options === 'object' ? options : {};
    const control = install(scope, {
      emit,
      spyMode: opts.spyMode,
      cryptoShim: opts.cryptoShim,
      page: opts.page,
    });
    const started = now();
    control.run(code);
    const spent = now() - started;
    // Timers and promises of the script get a moment to fire before the result is read, but never
    // so long that the host's limit would cut a script that had finished in time.
    const room = typeof limitMs === 'number' ? limitMs - spent - 25 : graceMs;
    const wait = typeof graceMs === 'number' ? max(0, min(graceMs, room, 500)) : 0;
    realSetTimeout(
      () => nativePost({ nonce, t: 'done', snapshot: control.snapshot(), ms: round(spent) }),
      wait,
    );
  };

  nativePost({ kind: 'ready' });
}
