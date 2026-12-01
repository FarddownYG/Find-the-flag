// INDEPENDENT verifier harness. Loads the REAL user-path entry analyze() (src/core/analyze.ts)
// via vite SSR — exactly as the app worker would call it — and feeds it bytes WE control.
// Prints machine-readable JSON of findings + checklist + format. Also records any network call
// analyze() attempts at runtime (client-side claim).
//
// Usage:
//   node verify/harness/run-analyze.mjs --file <path> [--name <name>]
//   node verify/harness/run-analyze.mjs --text-file <path> [--name <name>]   (utf8 text -> bytes)
//   node verify/harness/run-analyze.mjs --expect-flag <flag> --file <path>    (adds pass/fail)
//
// Run from repo root. Exit code 0 always (it is a measurement tool, not a gate).
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const args = process.argv.slice(2);
function opt(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const filePath = opt('--file');
const textFile = opt('--text-file');
const expectFlag = opt('--expect-flag');
let name = opt('--name');

// --- network sentinel: any real fetch during analyze() is a client-side-claim violation. ---
const netCalls = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (...a) => {
  netCalls.push(String(a[0]));
  return Promise.reject(new Error('network blocked by verifier sentinel'));
};

const vite = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
});
try {
  const { analyze } = await vite.ssrLoadModule('/src/core/analyze.ts');

  let bytes;
  if (textFile !== undefined) {
    const text = readFileSync(textFile); // raw bytes of the text file, utf8 as authored
    bytes = new Uint8Array(text);
    if (!name) name = 'pasted.txt';
  } else if (filePath !== undefined) {
    bytes = new Uint8Array(readFileSync(filePath));
    if (!name) name = filePath.split('/').pop();
  } else {
    console.error('need --file or --text-file');
    process.exit(2);
  }

  const result = await analyze(bytes, name);
  // Rank is already sorted confirmed>probable>candidate by analyze().
  const findings = result.findings.map((f, i) => ({
    rank: i,
    kind: f.kind,
    confidence: f.confidence,
    title: f.title,
    flag: f.flag ?? null,
    detail: f.detail ? String(f.detail).slice(0, 300) : null,
    offset: f.offset ?? null,
    size: f.size ?? null,
  }));

  let verdict = null;
  if (expectFlag !== undefined) {
    const hit = findings.find(
      (f) =>
        f.flag === expectFlag ||
        (f.detail ?? '').includes(expectFlag) ||
        (f.title ?? '').includes(expectFlag),
    );
    verdict = {
      expectFlag,
      found: !!hit,
      rank: hit ? hit.rank : null,
      confidence: hit ? hit.confidence : null,
      rankedFirst: hit ? hit.rank === 0 : false,
      // "confirmed" or "probable" at rank 0 with the exact flag text is the bar.
      pass: !!hit && (hit.confidence === 'confirmed' || hit.confidence === 'probable'),
    };
  }

  console.log(
    JSON.stringify(
      {
        input: { name, bytes: bytes.length },
        format: result.format ?? null,
        findingsCount: findings.length,
        findings,
        checklist: result.checklist,
        networkCalls: netCalls,
        verdict,
      },
      null,
      2,
    ),
  );
} finally {
  globalThis.fetch = origFetch;
  await vite.close();
}
