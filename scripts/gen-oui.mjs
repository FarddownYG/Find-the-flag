// Regenerates the offline MAC/OUI vendor table loaded on demand by the oui-lookup tool.
// Source: Wireshark "manuf" (community mirror), itself derived from the public IEEE registry.
// Usage: node scripts/gen-oui.mjs [path-to-manuf]   (downloads if no path given)
// Output: src/tools/forensics/_oui-data.txt  —  "hex<TAB>bits<TAB>short[<TAB>long]" per line.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SRC = 'https://raw.githubusercontent.com/boundary/wireshark/master/manuf';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src/tools/forensics/_oui-data.txt');

async function load(arg) {
  if (arg) return readFileSync(arg, 'utf8');
  const res = await fetch(SRC);
  if (!res.ok) throw new Error(`fetch ${SRC}: HTTP ${res.status}`);
  return await res.text();
}

const clean = (s) =>
  s
    .replace(/[^\x20-\x7e]/g, '') // ASCII printable only
    .split(/\s+/)
    .filter((w) => !w.includes('@')) // never ship an e-mail-looking token
    .join(' ')
    .trim();

const text = await load(process.argv[2]);
const lines = [];
let n = 0;
for (const raw of text.split(/\r?\n/)) {
  if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
  const tab = raw.indexOf('\t');
  if (tab < 0) continue;
  let prefix = raw.slice(0, tab).trim();
  const rest = raw.slice(tab + 1);
  const hash = rest.indexOf('#');
  const short = clean(hash < 0 ? rest : rest.slice(0, hash));
  const long = clean(hash < 0 ? '' : rest.slice(hash + 1));
  let bits;
  const slash = prefix.indexOf('/');
  if (slash >= 0) {
    bits = Number(prefix.slice(slash + 1));
    prefix = prefix.slice(0, slash);
  } else bits = null;
  const hex = prefix.replace(/[^0-9A-Fa-f]/g, '').toLowerCase();
  if (!hex) continue;
  if (bits == null) bits = hex.length * 4;
  if (bits < 1 || bits > 48) continue;
  const label = short || long;
  if (!label) continue;
  const fields = [hex, String(bits), label];
  if (long && long !== label) fields.push(long);
  lines.push(fields.join('\t'));
  n++;
}
lines.sort();
writeFileSync(out, lines.join('\n') + '\n');
console.log(
  `oui table: ${n} entries -> ${out} (${(lines.join('\n').length / 1024 / 1024).toFixed(2)} MiB)`,
);
