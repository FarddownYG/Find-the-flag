import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * `virtual:ftf-tool-graph`: which tool files reach registeredTools() through their imports.
 *
 * The tool worker loads only the tool it is asked to run (src/core/worker-registry.ts). A tool
 * that looks at the other tools (the cipher identifier, the JS deobfuscator...) needs all of them
 * registered first: this list says which ones, from the source itself, so a new tool that starts
 * using registeredTools() is covered without anyone keeping a list by hand.
 */
const ID = 'virtual:ftf-tool-graph';
const RESOLVED = '\0' + ID;
const IMPORT_RE =
  /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;

function resolveTs(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, join(base, 'index.ts')])
    if (c.endsWith('.ts') && existsSync(c)) return c;
  return null;
}

function toolFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...toolFiles(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.startsWith('_'))
      out.push(p);
  }
  return out;
}

/** Tool files (paths relative to src/core, as import.meta.glob keys them) that need every tool. */
export function toolsNeedingAll(srcDir: string): string[] {
  const toolList = resolve(srcDir, 'core/tool-list.ts');
  // Per file: does it name registeredTools itself, and what does it import (parsed once).
  const parsed = new Map<string, { hit: boolean; deps: string[] }>();
  const parse = (file: string) => {
    let p = parsed.get(file);
    if (!p) {
      const code = readFileSync(file, 'utf8');
      const deps = [...code.matchAll(IMPORT_RE)]
        .map((m) => resolveTs(file, (m[1] ?? m[2])!))
        .filter((d): d is string => d !== null && d !== toolList);
      p = { hit: file !== toolList && /\bregisteredTools\b/.test(code), deps };
      parsed.set(file, p);
    }
    return p;
  };
  // Plain graph walk per tool (no memo across tools: an import cycle cannot hide a hit).
  const reaches = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const p = parse(f);
      if (p.hit) return true;
      stack.push(...p.deps);
    }
    return false;
  };
  const coreDir = resolve(srcDir, 'core');
  return toolFiles(resolve(srcDir, 'tools'))
    .filter((f) => reaches(f))
    .map((f) => relative(coreDir, f).split('\\').join('/'))
    .map((p) => (p.startsWith('.') ? p : `./${p}`))
    .sort();
}

export function toolGraphPlugin(srcDir: string): Plugin {
  return {
    name: 'ftf-tool-graph',
    resolveId: (id) => (id === ID ? RESOLVED : null),
    load(id) {
      if (id !== RESOLVED) return null;
      return `export const NEEDS_ALL = ${JSON.stringify(toolsNeedingAll(srcDir))};`;
    },
  };
}
