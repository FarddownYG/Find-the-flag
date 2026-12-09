/**
 * The page side of the page bridge (core/page-bridge.ts): what the page does when the tool worker
 * asks. Only the services listed here exist. Imported by the runner only, never by a worker.
 */
import { cleanHookOptions, runInPage } from '../tools/forensics/_js-deobf-run';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Run a service for the tool worker. `signal` aborts when the run is cancelled. */
export async function servePage(
  service: string,
  payload: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  if (service === 'js-sandbox') {
    if (!isRecord(payload) || typeof payload['code'] !== 'string' || !isRecord(payload['opts'])) {
      throw new Error('Bad sandbox request.');
    }
    const opts = payload['opts'];
    const timeoutMs = opts['timeoutMs'];
    if (typeof timeoutMs !== 'number' || !(timeoutMs > 0) || timeoutMs > 10_000) {
      throw new Error('Bad sandbox time limit.');
    }
    return runInPage(payload['code'], { timeoutMs, hook: cleanHookOptions(opts['hook']) }, signal);
  }
  throw new Error(`Unknown page service: ${service}`);
}
