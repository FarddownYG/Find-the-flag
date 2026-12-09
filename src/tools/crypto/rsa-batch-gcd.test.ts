import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, generatePrimeSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { modInv } from './_bigint';
import tool from './rsa-batch-gcd';

const prime = () => generatePrimeSync(256, { bigint: true });
const run = (text: string) => tool.run(text, { e: '65537' }) as Output[];
const note = (o: Output[]) => o.find((x) => x.type === 'note');
const kvs = (o: Output[]) => o.flatMap((x) => (x.type === 'kv' ? [x] : []));
const get = (entries: [string, string][], k: string) => entries.find(([a]) => a === k)?.[1];

describe('rsa-batch-gcd', () => {
  it('recovers p, q, d for two moduli sharing a prime', () => {
    const p = prime();
    const q1 = prime();
    const q2 = prime();
    const out = run(`${p * q1}\n0x${(p * q2).toString(16)}`);
    expect(note(out)).toMatchObject({ level: 'success' });
    const k = kvs(out);
    expect(k).toHaveLength(2);
    for (const [kv, q] of [
      [k[0]!, q1],
      [k[1]!, q2],
    ] as const) {
      const gp = BigInt(get(kv.entries, 'p')!);
      const gq = BigInt(get(kv.entries, 'q')!);
      expect(gp * gq).toBe(p * q);
      expect(new Set([gp, gq])).toEqual(new Set([p, q]));
      const d = BigInt(get(kv.entries, 'Private exponent d (decimal)')!);
      expect(d).toBe(modInv(65537n, (p - 1n) * (q - 1n)));
      expect((d * 65537n) % ((p - 1n) * (q - 1n))).toBe(1n);
    }
  });

  it('reports no common factor for independent keys', () => {
    const [a, b] = [1, 2].map(() => {
      const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 512 });
      return BigInt(
        `0x${Buffer.from(publicKey.export({ format: 'jwk' }).n!, 'base64url').toString('hex')}`,
      );
    });
    const out = run(`${a}\n${b}`);
    expect(note(out)).toMatchObject({ level: 'warn' });
    expect(kvs(out)).toHaveLength(0);
  });

  it('parses PEM certificates (independent -> none)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftf-bgcd-'));
    try {
      const pems = [1, 2].map((i) => {
        const key = join(dir, `k${i}.pem`);
        const crt = join(dir, `c${i}.pem`);
        execFileSync(
          'openssl',
          [
            'req',
            '-x509',
            '-newkey',
            'rsa:1024',
            '-nodes',
            '-keyout',
            key,
            '-out',
            crt,
            '-subj',
            `/CN=host${i}`,
            '-days',
            '1',
          ],
          { stdio: 'ignore' },
        );
        return readFileSync(crt, 'utf8');
      });
      writeFileSync(join(dir, 'all.pem'), pems.join('\n'));
      const out = run(pems.join('\n'));
      expect(note(out)).toMatchObject({ level: 'warn' });
      expect(kvs(out)).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a single key', () => {
    expect(() => run(String(prime() * prime()))).toThrow(ToolError);
  });
});
