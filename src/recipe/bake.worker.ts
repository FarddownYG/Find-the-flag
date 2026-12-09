/// <reference lib="webworker" />
/**
 * The recipe worker: bakes off the page's thread, so a slow recipe or a big input never freezes
 * the workshop. One request at a time; the page terminates this worker to cancel a bake.
 */
import { setPageCaller } from '../core/page-bridge';
import type { PageReply } from '../core/worker-handler';
import { getLocale, isLocale, setLocale } from '../i18n';
import { runSandbox } from '../tools/forensics/_js-deobf-run';
import { bake, makeResolver } from './engine';
import type { BakeRequest, BakeResponse } from './bake-client';

/** Intermediate outputs kept for step-through (the final output is always whole). */
const PREVIEW_BYTES = 256 * 1024;

const post = (m: BakeResponse): void => self.postMessage(m);

// The JS sandbox is a frame only the page can make: custom operations ask the page for it.
let currentId = 0;
let calls = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
setPageCaller(
  (service, payload) =>
    new Promise<unknown>((resolve, reject) => {
      const call = ++calls;
      waiting.set(call, { resolve, reject });
      post({ id: currentId, pageCall: call, service, payload });
    }),
);

self.onmessage = async (ev: MessageEvent<BakeRequest | PageReply>) => {
  if ('pageReply' in ev.data) {
    const reply = ev.data;
    const w = waiting.get(reply.pageReply);
    if (!w) return;
    waiting.delete(reply.pageReply);
    if (reply.ok) w.resolve(reply.result);
    else w.reject(new Error(reply.error || 'The page could not answer.'));
    return;
  }
  const { id, recipe, input, approved, locale } = ev.data;
  currentId = id;
  try {
    if (isLocale(locale) && locale !== getLocale()) await setLocale(locale);
    const resolve = makeResolver(recipe.custom, runSandbox, new Set(approved));
    const result = await bake(recipe, input, resolve, { previewBytes: PREVIEW_BYTES });
    post({ id, ok: true, result });
  } catch (e) {
    post({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
