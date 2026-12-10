import { describe, expect, it } from 'vitest';
import { getTool } from '../core/registry';
import { CRACKING_GROUPS, CRACKING_TOOL_IDS } from './data';

describe('the cracking directory', () => {
  it('references only tools that exist in the registry', () => {
    for (const id of CRACKING_TOOL_IDS) expect(getTool(id), id).toBeDefined();
  });

  it('has a unique entry per tool', () => {
    expect(new Set(CRACKING_TOOL_IDS).size).toBe(CRACKING_TOOL_IDS.length);
  });

  it('gives every group a stable id and at least one tool', () => {
    const ids = CRACKING_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const g of CRACKING_GROUPS) {
      expect(g.id, g.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(g.tools.length, g.id).toBeGreaterThan(0);
    }
  });

  it('describes the input, extraction and export of every tool', () => {
    for (const g of CRACKING_GROUPS)
      for (const t of g.tools) {
        expect(t.input.trim(), t.tool).not.toBe('');
        expect(t.extracts.trim() || t.cracks.trim(), t.tool).not.toBe('');
      }
  });

  it('lists the heavy crackers the thread shipped', () => {
    for (const id of ['kerberos-extract', 'shadow-crack', 'ntlm-crack', 'pdf-crack'])
      expect(CRACKING_TOOL_IDS).toContain(id);
  });
});
