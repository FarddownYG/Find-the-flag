import { NEEDS_ALL } from 'virtual:ftf-tool-graph';
import { setRegisteredTools } from './tool-list';
import { CATEGORIES, type AnyTool } from './types';

/**
 * The tool worker's registry: one chunk per tool, loaded when that tool first runs, instead of
 * the whole toolbox before the first result. A tool whose imports reach registeredTools() (it
 * looks at the other tools: the cipher identifier, the JS deobfuscator...) gets every tool
 * loaded and registered first; scripts/vite-tool-graph.ts finds those from the source.
 *
 * Same discovery rules as registry.ts (the page's), which validates the tools.
 */
const loaders = import.meta.glob<{ default: AnyTool }>([
  '../tools/**/*.ts',
  '!../tools/**/*.test.ts',
  '!../tools/**/_*.ts',
]);
const needsAll = new Set<string>(NEEDS_ALL);
/** Tool files are named after their id (registry.test.ts checks it), with listed exceptions. */
const byId = new Map<string, string>();
for (const path of Object.keys(loaders)) byId.set(path.replace(/^.*\/|\.ts$/g, ''), path);

const loaded = new Map<string, AnyTool>();
let everything: Promise<void> | null = null;

async function loadFile(path: string): Promise<AnyTool | undefined> {
  const tool = (await loaders[path]!()).default;
  if (tool?.id) loaded.set(tool.id, tool);
  return tool;
}

/** Load and register every tool (in the page's order, hidden ones left out of the list). */
export function loadAllTools(): Promise<void> {
  everything ??= Promise.all(Object.keys(loaders).map(loadFile)).then(() => {
    const order = new Map(CATEGORIES.map((c, i) => [c.id, i]));
    setRegisteredTools(
      [...loaded.values()]
        .filter((t) => !t.hidden)
        .sort(
          (a, b) => order.get(a.category)! - order.get(b.category)! || a.name.localeCompare(b.name),
        ),
    );
  });
  return everything;
}

/** The tool to run, with whatever it needs loaded. Unknown id: undefined. */
export async function loadTool(id: string): Promise<AnyTool | undefined> {
  const path = byId.get(id);
  if (path && !needsAll.has(path)) {
    const tool = loaded.get(id) ?? (await loadFile(path));
    if (tool?.id === id) return tool;
  }
  // A tool that needs the others, or a file not named after its id: load everything.
  await loadAllTools();
  return loaded.get(id);
}
