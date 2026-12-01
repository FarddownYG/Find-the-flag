// INDEPENDENT verifier harness #2: drive ANY selectable tool by id, headless, through its real
// run(input, options) — the same function the worker calls. Lets us feed inputs WE generate and
// judge the output, without trusting the tool's own examples/tests.
//
// Usage:
//   node verify/harness/run-tool.mjs --id base64 --text 'ZmZ...' --opt mode=decode
//   node verify/harness/run-tool.mjs --id caesar --text-file in.txt --opt mode=brute
//   node verify/harness/run-tool.mjs --id lsb --file in.png --opt channel=r
// Options: repeat --opt key=value ; value coerced true/false->bool, number->number, else string.
// Prints JSON of the outputs (text/table/kv/note/bytes-preview). Records network calls. Exit 0.
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const args = process.argv.slice(2);
function opt(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function coerce(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}
const id = opt('--id');
const text = opt('--text');
const textFile = opt('--text-file');
const filePath = opt('--file');
const name = opt('--name');
const overrides = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--opt') {
    const eq = args[i + 1].indexOf('=');
    overrides[args[i + 1].slice(0, eq)] = coerce(args[i + 1].slice(eq + 1));
  }
}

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
  const { getTool, defaultOptions } = await vite.ssrLoadModule('/src/core/registry.ts');
  const { prepareInput } = await vite.ssrLoadModule('/src/core/prepare.ts');
  const tool = getTool(id);
  if (!tool) {
    console.log(JSON.stringify({ error: `no tool with id ${id}` }));
    process.exit(0);
  }

  let raw;
  if (filePath !== undefined) raw = { bytes: new Uint8Array(readFileSync(filePath)), name: name ?? filePath.split('/').pop() };
  else if (textFile !== undefined) raw = { text: readFileSync(textFile, 'utf8'), name };
  else raw = { text: text ?? '', name };

  const input = await prepareInput(tool.input, raw);
  const options = { ...defaultOptions(tool), ...overrides };

  let outputs, error = null;
  try {
    outputs = await tool.run(input, options);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    outputs = [];
  }

  const td = new TextDecoder();
  const rendered = (outputs ?? []).map((o) => {
    switch (o.type) {
      case 'text': return { type: 'text', label: o.label ?? null, value: String(o.value).slice(0, 600) };
      case 'note': return { type: 'note', level: o.level ?? null, text: String(o.text).slice(0, 400) };
      case 'kv': return { type: 'kv', label: o.label ?? null, entries: o.entries.slice(0, 40) };
      case 'table': return { type: 'table', label: o.label ?? null, columns: o.columns, rows: o.rows.slice(0, 40), highlight: o.highlight ?? null };
      case 'bytes': {
        const u = o.value; const utf8 = td.decode(u.subarray(0, 400));
        return { type: 'bytes', label: o.label ?? null, filename: o.filename ?? null, len: u.length, utf8Preview: utf8 };
      }
      case 'picture': return { type: 'picture', mime: o.mime, len: o.data?.length ?? null, filename: o.filename ?? null };
      case 'image': return { type: 'image', w: o.image?.width, h: o.image?.height, label: o.label ?? null };
      case 'audio': return { type: 'audio', label: o.label ?? null };
      case 'files': return { type: 'files', files: (o.files ?? []).map((f) => ({ name: f.name, len: f.data?.length ?? null, note: f.note ?? null, utf8: td.decode((f.data ?? new Uint8Array()).subarray(0, 200)) })) };
      default: return { type: o.type, raw: JSON.stringify(o).slice(0, 300) };
    }
  });

  console.log(JSON.stringify({ id, input: tool.input, options, outputCount: rendered.length, outputs: rendered, error, networkCalls: netCalls }, null, 2));
} finally {
  globalThis.fetch = origFetch;
  await vite.close();
}
