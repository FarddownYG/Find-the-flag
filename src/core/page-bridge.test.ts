import { describe, expect, it } from 'vitest';
import { pageCaller } from './page-bridge';
import { servePage } from './page-services';
import { createWorkerHandler, type RunResponse } from './worker-handler';

describe('page bridge', () => {
  it('a tool in the worker asks the page, and the reply comes back to it', async () => {
    const posted: RunResponse[] = [];
    const handle = createWorkerHandler((r) => posted.push(r));
    const call = pageCaller();
    expect(call).not.toBeNull();
    const answer = call!('js-sandbox', { code: 'x' });
    expect(posted).toEqual([
      {
        status: 'page-call',
        call: 1,
        service: 'js-sandbox',
        payload: { code: 'x' },
        id: 0,
        held: null,
      },
    ]);
    await handle({ pageReply: 1, ok: true, result: { done: 1 } });
    await expect(answer).resolves.toEqual({ done: 1 });
    const failing = call!('js-sandbox', {});
    await handle({ pageReply: 2, ok: false, error: 'no frame' });
    await expect(failing).rejects.toThrow('no frame');
  });

  it('the page refuses malformed sandbox requests', async () => {
    const signal = new AbortController().signal;
    await expect(servePage('js-sandbox', { code: 1, opts: {} }, signal)).rejects.toThrow(
      'Bad sandbox request',
    );
    await expect(
      servePage('js-sandbox', { code: 'x', opts: { timeoutMs: 1e9 } }, signal),
    ).rejects.toThrow('Bad sandbox time limit');
    await expect(servePage('other', {}, signal)).rejects.toThrow('Unknown page service');
  });
});
