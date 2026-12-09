import { defineTool, text } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { parsePem, parseRsaPublicKeyDer } from '../forensics/_pem';
import { parseCertificate } from '../forensics/_x509';
import { bitLength, gcd, modInv, parseBigInt, toHexString } from './_bigint';

const T = toolT('rsa-batch-gcd');

/** Pairwise gcd is O(k²): beyond this many keys we only look at the first ones. */
const MAX_KEYS = 500;

interface Key {
  label: string;
  n: bigint;
}

interface Broken {
  key: Key;
  p: bigint;
  q: bigint;
  with: string;
}

const short = (n: bigint): string => {
  const s = n.toString();
  return s.length > 40 ? `${s.slice(0, 18)}…${s.slice(-18)} (${bitLength(n)} bits)` : s;
};

function parseKeys(input: string): Key[] {
  const keys: Key[] = [];
  if (input.includes('-----BEGIN')) {
    for (const block of parsePem(input)) {
      const label = T('label.key', { i: keys.length + 1 });
      try {
        if (block.label === 'CERTIFICATE') {
          const cert = parseCertificate(block.der);
          if (cert.rsa) keys.push({ label: cert.subject || label, n: cert.rsa.n });
        } else if (block.label === 'PUBLIC KEY' || block.label === 'RSA PUBLIC KEY') {
          keys.push({ label, n: parseRsaPublicKeyDer(block.der).n });
        }
      } catch (err) {
        throw new ToolError(
          T('error.badBlock', { label: block.label, msg: err instanceof Error ? err.message : '' }),
        );
      }
    }
    return keys;
  }
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const n = parseBigInt(line);
    if (n === null || n < 4n) throw new ToolError(T('error.badLine', { line: line.slice(0, 40) }));
    keys.push({ label: T('label.key', { i: keys.length + 1 }), n });
  }
  return keys;
}

export default defineTool({
  id: 'rsa-batch-gcd',
  category: 'crypto',
  input: 'text',
  name: 'RSA batch-GCD (shared factors)',
  description:
    'Breaks RSA keys that share a prime factor by taking the gcd of every pair of moduli.',
  placeholder:
    'Paste RSA moduli (one per line: decimal or 0x hex), or PEM public keys / certificates',
  tags: [
    'rsa',
    'batch gcd',
    'common factor',
    'shared prime',
    'gcd',
    'modulus',
    'weak rng',
    'factorisation',
    '公約数',
  ],
  options: { e: text('Public exponent (for key reconstruction)', '65537') },
  examples: [
    {
      label: 'Two moduli sharing a prime',
      input:
        '9781628694868369852067923319416998253961306685587638106098575583150443457421335881453438582537979035779063084675607539835484208902425174011925869305972603\n8838348917082053981453097477782703229536935302210867407136455605004304301461129772154300385932638416896671605516587956044740352477986431075795087169765877',
      expect: 'shared',
    },
  ],
  run(input, { e }) {
    let keys = parseKeys(input);
    if (keys.length < 2) throw new ToolError(T('error.needTwo'));
    const out: Output[] = [];
    if (keys.length > MAX_KEYS) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('note.truncated', { max: MAX_KEYS, total: keys.length }),
      });
      keys = keys.slice(0, MAX_KEYS);
    }
    const exp = parseBigInt(e.trim() === '' ? '65537' : e);
    if (exp === null || exp < 3n) throw new ToolError(T('error.badE'));

    const broken = new Map<number, Broken>();
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const a = keys[i]!;
        const b = keys[j]!;
        if (a.n === b.n) continue;
        const g = gcd(a.n, b.n);
        if (g <= 1n || g >= a.n || g >= b.n) continue;
        if (!broken.has(i)) broken.set(i, { key: a, p: g, q: a.n / g, with: b.label });
        if (!broken.has(j)) broken.set(j, { key: b, p: g, q: b.n / g, with: a.label });
      }
    }

    if (broken.size === 0) {
      out.push({
        type: 'note',
        level: 'warn',
        text: T('verdict.none', { count: keys.length }),
      });
      out.push({ type: 'note', level: 'info', text: T('note.how') });
      return out;
    }

    out.push({
      type: 'note',
      level: 'success',
      text: T('verdict.found', { broken: broken.size, total: keys.length }),
    });
    for (const [, r] of [...broken].sort((x, y) => x[0] - y[0])) {
      const phi = (r.p - 1n) * (r.q - 1n);
      const d = modInv(exp, phi);
      const entries: [string, string][] = [
        [T('kv.n'), short(r.key.n)],
        [T('kv.nFull'), r.key.n.toString()],
        ['p', r.p.toString()],
        ['q', r.q.toString()],
        [T('kv.d'), d === null ? T('kv.noD') : d.toString()],
        [T('kv.dHex'), d === null ? T('kv.noD') : toHexString(d)],
        [T('kv.sharedWith'), r.with],
      ];
      out.push({ type: 'kv', label: r.key.label, entries });
    }
    return out;
  },
});
