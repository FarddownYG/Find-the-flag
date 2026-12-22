import { toolT } from '../../i18n/tool-text';
import { gcd, modInv } from '../crypto/_bigint';
import { factorize, fermat } from '../crypto/_rsa-factor';
import { loadRsaPrivateKey } from './_pem';
import { matchLibrary } from './_tls-key-library';

export type KeySource = 'provided' | 'library' | 'cracked' | 'none';

export interface FoundKey {
  n: bigint;
  e: bigint;
  d: bigint;
  p?: bigint;
  q?: bigint;
}

export interface KeyFindResult {
  source: KeySource;
  key?: FoundKey;
  libraryLabel?: string;
  weakness?: string;
  /** key.n === cert.n */
  modulusVerified: boolean;
  /** Trace lisible « comment j'ai trouvé ». */
  steps: string[];
  nDecimal: string;
  factordbCommand: string;
  warnings: string[];
}

const T = toolT('tls-decrypt');
const FERMAT_MAX_ITERATIONS = 50_000_000;

/** Reconstruit la clé privée depuis les facteurs : d = e^-1 mod lcm(p-1, q-1). */
export function reconstructFromPQ(n: bigint, e: bigint, p: bigint, q: bigint): FoundKey {
  if (p * q !== n) throw new Error('p * q ne vaut pas n');
  const p1 = p - 1n;
  const q1 = q - 1n;
  const lambda = (p1 * q1) / gcd(p1, q1);
  const d = modInv(e, lambda);
  if (d === null) throw new Error("e n'est pas inversible modulo lcm(p-1, q-1)");
  return { n, e, d, p, q };
}

export async function findRsaKey(
  cert: { n: bigint; e: bigint; bits: number },
  opts?: { providedKeyDer?: Uint8Array; budgetMs?: number },
): Promise<KeyFindResult> {
  const nDecimal = cert.n.toString(10);
  const factordbCommand = `curl "http://factordb.com/api?query=${nDecimal}"`;
  const steps: string[] = [];
  const warnings: string[] = [];
  const base = { nDecimal, factordbCommand, steps, warnings };

  // 1. Clé fournie
  if (opts?.providedKeyDer) {
    try {
      const k = loadRsaPrivateKey(opts.providedKeyDer);
      if (k.n === cert.n) {
        steps.push(T('key.same'));
        return {
          ...base,
          source: 'provided',
          key: { n: k.n, e: k.e, d: k.d, p: k.p, q: k.q },
          modulusVerified: true,
        };
      }
      warnings.push(T('key.other'));
      steps.push(T('key.other'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(T('key.unreadable', { message: msg }));
      steps.push(T('key.unreadable', { message: msg }));
    }
  }

  // 2. Bibliothèque
  const entry = matchLibrary(cert.n);
  if (entry) {
    const k = loadRsaPrivateKey(entry.der);
    steps.push(T('key.library', { label: entry.label }));
    return {
      ...base,
      source: 'library',
      key: { n: k.n, e: k.e, d: k.d, p: k.p, q: k.q },
      libraryLabel: entry.label,
      modulusVerified: k.n === cert.n,
    };
  }

  // 3. Cassage borné
  const budget = opts?.budgetMs ?? 3000;
  const f = fermat(cert.n, FERMAT_MAX_ITERATIONS, Date.now() + budget);
  if (f !== null) {
    const p = f;
    const q = cert.n / f;
    const key = reconstructFromPQ(cert.n, cert.e, p, q);
    steps.push(T('key.factored', { methods: 'Fermat', p: p.toString(10), q: q.toString(10) }));
    return {
      ...base,
      source: 'cracked',
      key,
      weakness: T('key.weakClose'),
      modulusVerified: key.n === cert.n,
    };
  }
  const fact = factorize(cert.n, budget);
  if (fact.complete && fact.primes.size === 2) {
    const [p, q] = [...fact.primes.keys()];
    if (
      p !== undefined &&
      q !== undefined &&
      fact.primes.get(p) === 1 &&
      fact.primes.get(q) === 1
    ) {
      const key = reconstructFromPQ(cert.n, cert.e, p, q);
      const methods = fact.methods.length ? fact.methods.join(' / ') : '?';
      steps.push(T('key.factored', { methods, p: p.toString(10), q: q.toString(10) }));
      return {
        ...base,
        source: 'cracked',
        key,
        weakness: T('key.weakFactors', { methods }),
        modulusVerified: key.n === cert.n,
      };
    }
  }

  // 4. Échec
  steps.push(
    T('key.noLibrary'),
    T('key.noWeak'),
    T('key.noGeneric', { bits: cert.bits }),
    T('key.next'),
  );
  return { ...base, source: 'none', modulusVerified: false };
}
