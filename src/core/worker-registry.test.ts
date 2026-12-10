import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { toolsNeedingAll } from '../../scripts/vite-tool-graph';
import { TOOLS, getTool } from './registry';
import { registeredTools } from './tool-list';
import { loadTool } from './worker-registry';

// The page registry (./registry) registers everything on import: snapshot what the worker
// registry must reproduce, then reset the shared list to watch the worker fill it.
const pageList = TOOLS.map((t) => t.id);

describe('worker registry (one chunk per tool)', () => {
  it('finds the tools that look at the others from their imports', () => {
    const list = toolsNeedingAll(fileURLToPath(new URL('..', import.meta.url)));
    expect(list).toContain('../tools/crypto/cipher-identify.ts');
    expect(list).toContain('../tools/forensics/js-deobfuscate.ts');
    expect(list).toContain('../tools/stego/lsb.ts');
    expect(list).not.toContain('../tools/encoding/base64.ts');
  });

  it('loads every tool by its id, the same tool the page lists', async () => {
    for (const id of [...pageList, 'analyze']) {
      const tool = await loadTool(id);
      expect(tool?.id, id).toBe(id);
      expect(tool?.name).toBe(getTool(id)?.name);
      expect(typeof tool?.run).toBe('function');
    }
    expect(await loadTool('no-such-tool')).toBeUndefined();
  });

  it('registers every tool, in the page order, once a tool needs them', async () => {
    await loadTool('cipher-identify');
    expect(registeredTools().map((t) => t.id)).toEqual(pageList);
  });
});
