import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { stripToolRunPlugin } from './scripts/vite-strip-tool-run';
import { toolGraphPlugin } from './scripts/vite-tool-graph';

const src = fileURLToPath(new URL('./src', import.meta.url));

export default defineConfig({
  // Relative base: the build works from any static host or sub-path (GitHub Pages, IPFS, file share).
  base: './',
  // The page never runs tools (the worker does): its bundle drops run() and what only run() uses.
  plugins: [stripToolRunPlugin(), toolGraphPlugin(src)],
  // No data: URIs: small font subsets would otherwise be inlined, which the strict CSP
  // (font-src 'self') rightly refuses.
  build: {
    target: 'es2022',
    sourcemap: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      // Page bundle (workers have their own options): tool, core and library modules have no
      // import-time effects the page relies on, so one whose exports the page never uses (after
      // run() is stripped) is dropped instead of kept for its top-level statements.
      treeshake: {
        moduleSideEffects: (id: string) =>
          !/\/src\/(tools|core|lib)\/|\/node_modules\/(hash-wasm|jsqr|exifr|jpeg-js|fast-png|iobuffer|@noble\/ciphers|fflate)\//.test(
            id,
          ),
      },
    },
  },
  // Top-level plugins reach workers in dev only; the build needs them listed here too.
  worker: { format: 'es', plugins: () => [toolGraphPlugin(src)] },
  test: {
    include: ['src/**/*.test.ts', 'bench/**/*.test.ts'],
    environment: 'node',
    // Some suites stream tens of MiB or run every reference case: seconds on a quiet machine,
    // more on a shared CI runner. Speed budgets are asserted explicitly where they matter.
    testTimeout: 30_000,
    // The registry is an import.meta.glob: a cached transform would hide newly added tools.
    fsModuleCache: false,
  },
});
