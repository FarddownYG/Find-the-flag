import { describe, expect, it } from 'vitest';
import { stripToolRun } from '../../scripts/vite-strip-tool-run';

describe('page bundle: tools without run()', () => {
  const forms = {
    method: `defineTool({ id: 'a', run(input) { return heavy(input); }, examples: [] });`,
    asyncMethod: `defineTool({ id: 'a', async run(input) { return heavy(input); } });`,
    property: `defineTool({ id: 'a', run: (input) => heavy(input), detect: () => null });`,
    shorthand: `function run(i) { return heavy(i); }\nexport default defineTool({ id: 'a', run });`,
  };
  it.each(Object.entries(forms))('%s', (_form, code) => {
    const out = stripToolRun(code, 'x.ts')!;
    expect(out).toMatch(/run: __ftfRunInWorker\b/);
    // Inside the tool definition, nothing of the original run() is left (a separate function
    // declaration stays in the source and goes with tree-shaking once nothing references it).
    const def = out.slice(out.indexOf('defineTool('), out.indexOf('function __ftfRunInWorker'));
    expect(def).not.toMatch(/run\s*\(|run: \(|heavy|run \}/);
  });

  it('keeps everything else, and leaves files without defineTool alone', () => {
    expect(stripToolRun(forms.property, 'x.ts')).toContain('detect: () => null');
    expect(stripToolRun(`export const run = 1;`, 'x.ts')).toBeNull();
    // A run() nested in another object (an option, a helper) is not the tool's.
    expect(stripToolRun(`defineTool({ id: 'a', x: { run() {} } })`, 'x.ts')).toBeNull();
  });
});
