/**
 * Page side of the recipe worker. A new bake while one is running terminates the worker (the
 * running bake is abandoned, its promise rejects with BakeCancelled): typing never queues work.
 */
import type { PageServiceName } from '../core/page-bridge';
import { servePage } from '../core/page-services';
import type { PageReply } from '../core/worker-handler';
import { getLocale } from '../i18n';
import { runSandbox } from '../tools/forensics/_js-deobf-run';
import { bake, makeResolver } from './engine';
import type { BakeResult, Recipe } from './types';

export interface BakeRequest {
  id: number;
  recipe: Recipe;
  input: Uint8Array;
  /** Ids of the custom operations the user has approved. */
  approved: string[];
  locale: string;
}

export type BakeResponse =
  | { id: number; ok: true; result: BakeResult }
  | { id: number; ok: false; error: string }
  /** A custom operation needs the JS sandbox frame, which only the page can make. */
  | { id: number; pageCall: number; service: PageServiceName; payload: unknown };

export class BakeCancelled extends Error {
  override name = 'BakeCancelled';
}

export class Baker {
  private worker: Worker | null = null;
  private seq = 0;
  private pending: { id: number; reject: (e: Error) => void } | null = null;
  /** Removes the sandbox frames of the running bake when it is cancelled. */
  private pageWork: AbortController | null = null;

  bake(recipe: Recipe, input: Uint8Array, approved: readonly string[]): Promise<BakeResult> {
    this.cancel();
    if (typeof Worker !== 'function') {
      return bake(recipe, input, makeResolver(recipe.custom, runSandbox, new Set(approved)));
    }
    const worker = (this.worker ??= new Worker(new URL('./bake.worker.ts', import.meta.url), {
      type: 'module',
    }));
    const id = ++this.seq;
    const pageWork = new AbortController();
    this.pageWork = pageWork;
    return new Promise<BakeResult>((resolve, reject) => {
      this.pending = { id, reject };
      worker.onmessage = (ev: MessageEvent<BakeResponse>) => {
        const res = ev.data;
        if (res.id !== id) return;
        if ('pageCall' in res) {
          const answer = (reply: Omit<PageReply, 'pageReply'>) => {
            if (this.pending?.id === id) {
              worker.postMessage({ pageReply: res.pageCall, ...reply } satisfies PageReply);
            }
          };
          servePage(res.service, res.payload, pageWork.signal).then(
            (result) => answer({ ok: true, result }),
            (e: unknown) =>
              answer({ ok: false, error: e instanceof Error ? e.message : String(e) }),
          );
          return;
        }
        this.pending = null;
        if (res.ok) resolve(res.result);
        else reject(new Error(res.error));
      };
      worker.onerror = (ev) => {
        ev.preventDefault();
        if (this.pending?.id !== id) return;
        this.pending = null;
        this.worker?.terminate();
        this.worker = null;
        reject(new Error(ev.message || 'The recipe worker crashed.'));
      };
      const req: BakeRequest = { id, recipe, input, approved: [...approved], locale: getLocale() };
      worker.postMessage(req);
    });
  }

  /** Abandon the running bake (if any) and drop the worker with it. */
  cancel(): void {
    this.pageWork?.abort();
    this.pageWork = null;
    if (!this.pending) return;
    this.worker?.terminate();
    this.worker = null;
    this.pending.reject(new BakeCancelled());
    this.pending = null;
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }
}
