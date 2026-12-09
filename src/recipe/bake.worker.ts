/// <reference lib="webworker" />
/**
 * The recipe worker: bakes off the page's thread, so a slow recipe or a big input never freezes
 * the workshop. One request at a time; the page terminates this worker to cancel a bake.
 */
import { getLocale, isLocale, setLocale } from '../i18n';
import { runSandbox } from '../tools/forensics/_js-deobf-run';
import { bake, makeResolver } from './engine';
import type { BakeRequest, BakeResponse } from './bake-client';

/** Intermediate outputs kept for step-through (the final output is always whole). */
const PREVIEW_BYTES = 256 * 1024;

const post = (m: BakeResponse): void => self.postMessage(m);

self.onmessage = async (ev: MessageEvent<BakeRequest>) => {
  const { id, recipe, input, approved, locale } = ev.data;
  try {
    if (isLocale(locale) && locale !== getLocale()) await setLocale(locale);
    const resolve = makeResolver(recipe.custom, runSandbox, new Set(approved));
    const result = await bake(recipe, input, resolve, { previewBytes: PREVIEW_BYTES });
    post({ id, ok: true, result });
  } catch (e) {
    post({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
