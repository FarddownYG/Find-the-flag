/**
 * The few things a tool running in the tool worker must ask the page for, because only a page
 * has them (an iframe, today: the JavaScript sandbox frame). The worker asks with callPage(); the
 * runner, on the page, answers with servePage(). Requests and answers are plain data.
 *
 * The services themselves are in core/page-services.ts (page side only).
 */

export type PageServiceName = 'js-sandbox';

type Caller = (service: PageServiceName, payload: unknown) => Promise<unknown>;

let caller: Caller | null = null;

/** Set by the worker handler: how a tool in this worker reaches the page (null on the page). */
export function setPageCaller(fn: Caller | null): void {
  caller = fn;
}

export function pageCaller(): Caller | null {
  return caller;
}
