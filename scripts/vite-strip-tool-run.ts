import ts from 'typescript';
import type { Plugin } from 'vite';

/**
 * Page bundle only: drop each tool's run() so the code it alone uses leaves the first download.
 *
 * The page eagerly imports every tool for its catalog, search and detectors (name, options,
 * examples, detect(), keypad()), but it never calls run(): tools run in the worker
 * (src/core/runner.ts), whose bundle is built separately and keeps everything. Replacing the
 * run property by a stub lets tree-shaking remove the parsers, decoders and libraries that only
 * run() reaches. In `vite build`, top-level plugins do not apply to worker bundles; the plugin
 * is build-only because in dev the page and the worker share the same transformed modules.
 */
const TOOL_FILE = /\/src\/tools\/(?:[^/]+\/)*(?!_)[^/]+\.ts$/;
const STUB = '__ftfRunInWorker';

export function stripToolRun(code: string, fileName: string): string | null {
  if (!code.includes('defineTool')) return null;
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: { start: number; end: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'defineTool' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      for (const p of node.arguments[0].properties) {
        const name = p.name && ts.isIdentifier(p.name) ? p.name.text : undefined;
        if (name !== 'run') continue;
        if (
          ts.isPropertyAssignment(p) ||
          ts.isMethodDeclaration(p) ||
          ts.isShorthandPropertyAssignment(p)
        )
          edits.push({ start: p.getStart(sf), end: p.getEnd() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!edits.length) return null;
  let out = code;
  for (const e of edits.sort((a, b) => b.start - a.start))
    out = out.slice(0, e.start) + `run: ${STUB}` + out.slice(e.end);
  return (
    out +
    `\nfunction ${STUB}(): never {\n  throw new Error('Tools run in the worker bundle.');\n}\n`
  );
}

export function stripToolRunPlugin(): Plugin {
  return {
    name: 'ftf-strip-tool-run',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]!;
      if (!TOOL_FILE.test(file) || file.endsWith('.test.ts')) return null;
      const out = stripToolRun(code, file);
      return out === null ? null : { code: out, map: null };
    },
  };
}
