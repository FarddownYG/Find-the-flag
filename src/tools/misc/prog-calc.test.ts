import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import tool from './prog-calc';

type Opts = Parameters<typeof tool.run>[1];
const defaults: Opts = { bare: 'decimal', width: 'unbounded', sign: 'signed' };

const run = async (input: string, opts: Partial<Opts> = {}): Promise<Output[]> =>
  tool.run(input, { ...defaults, ...opts });

async function kv(input: string, opts: Partial<Opts> = {}): Promise<Map<string, string>> {
  const block = (await run(input, opts)).find((o) => o.type === 'kv');
  if (!block || block.type !== 'kv') throw new Error('no kv block');
  return new Map(block.entries);
}
const dec = async (input: string, opts: Partial<Opts> = {}) =>
  (await kv(input, opts)).get('Decimal');
const texts = async (input: string, opts: Partial<Opts> = {}) =>
  (await run(input, opts)).flatMap((o) => (o.type === 'text' ? [o.value] : []));

// Expected values below come from Python: print(0x0af0-0x09f0), ctypes.c_int32/c_uint8..., etc.
describe('arithmetic', () => {
  it('answers the original question: 0x0af0 - 0x09f0', async () => {
    expect(await dec('0x0af0 − 0x09f0 = ?')).toBe('256');
    expect(await texts('0x0af0 − 0x09f0 = ?')).toEqual(['2800 - 2544 = 256']);
  });

  it('mixes bases', async () => {
    expect(await dec('0b1010 + 0o17 * 3')).toBe('55');
    expect(await dec('0xaf0')).toBe('2800');
    expect(await dec('0AF0h')).toBe('2800');
    expect(await dec('0xdead_beef')).toBe('3735928559');
    expect(await dec("'A' + 1")).toBe('66');
    expect(await dec('0755')).toBe('755');
  });

  it('follows Python precedence and associativity', async () => {
    expect(await dec('-2**2')).toBe('-4');
    expect(await dec('2**3**2')).toBe('512');
    expect(await dec('5 << 3 | 1 ^ 3 & 2')).toBe('43');
    expect(await dec('~0x0f & 0xff')).toBe('240');
    expect(await dec('(1 + 2) * 3 - 4')).toBe('5');
    expect(await dec('2 * -3')).toBe('-6');
    expect(await dec('1 << 70')).toBe('1180591620717411303424');
    expect(await dec('-8 >> 1')).toBe('-4');
  });

  it('truncates division toward zero and keeps the dividend sign for %', async () => {
    expect(await dec('-7 / 2')).toBe('-3');
    expect(await dec('-7 % 2')).toBe('-1');
    expect(await dec('7 % -3')).toBe('1');
    expect(await dec('7 / -2')).toBe('-3');
  });

  it('notes the exact quotient when a division has a remainder', async () => {
    const out = await run('7 / 2');
    const note = out.find((o) => o.type === 'note');
    expect(note && note.type === 'note' && note.text).toContain('3.5');
    expect((await run('8 / 2')).some((o) => o.type === 'note')).toBe(false);
    const third = (await run('1 / 3')).find((o) => o.type === 'note');
    expect(third && third.type === 'note' && third.text).toContain('0.3333333333');
  });

  it('reads bare numbers as hex on request', async () => {
    expect(await dec('af0 - 9f0', { bare: 'hex' })).toBe('256');
    await expect(run('af0 - 9f0')).rejects.toThrow(/af0/);
  });

  it('accepts typographic operators and a trailing = ?', async () => {
    expect(await dec('6 × 7 =')).toBe('42');
    expect(await dec('10 ÷ 3 =?')).toBe('3');
    expect(await dec('10 – 4')).toBe('6');
  });
});

describe('fixed width', () => {
  it('wraps like a C register (ctypes)', async () => {
    expect(await dec('0x7fffffff + 1', { width: '32' })).toBe('-2147483648');
    expect(await dec('200 + 100', { width: '8', sign: 'unsigned' })).toBe('44');
    expect(await dec('-128 - 1', { width: '8' })).toBe('127');
    expect(await dec('0xff', { width: '8' })).toBe('-1');
    expect(await dec('~0', { width: '32', sign: 'unsigned' })).toBe('4294967295');
    expect(await dec('300 * 300', { width: '16' })).toBe('24464');
    expect(await dec('0xffffffff + 1', { width: '32', sign: 'unsigned' })).toBe('0');
  });

  it('shifts arithmetically when signed and logically when unsigned', async () => {
    expect(await dec('0xf8 >> 1', { width: '8' })).toBe('-4');
    expect(await dec('0xf8 >> 1', { width: '8', sign: 'unsigned' })).toBe('124');
  });

  it('shows hex padded to the width and both interpretations', async () => {
    const r = await kv('-1', { width: '8' });
    expect(r.get('Hex')).toBe('0xff');
    expect(r.get('Binary')).toBe('0b11111111');
    expect(r.get('Unsigned')).toBe('255');
    expect(r.get('Signed')).toBe('-1');
    const s = await kv('-2', { width: '16' });
    expect(s.get('Hex')).toBe('0xfffe');
    expect((await kv('5', { width: '32' })).get('Hex')).toBe('0x00000005');
    expect((await kv('-5', { width: '64', sign: 'unsigned' })).get('Decimal')).toBe(
      '18446744073709551611',
    );
    expect((await kv('2**63', { width: '64' })).get('Decimal')).toBe('-9223372036854775808');
  });
});

describe('forms', () => {
  it('writes every base, grouped bits, character and text', async () => {
    const r = await kv('0x4142');
    expect(r.get('Decimal')).toBe('16706');
    expect(r.get('Hex')).toBe('0x4142');
    expect(r.get('Octal')).toBe('0o40502');
    expect(r.get('Binary')).toBe('0b100000101000010');
    expect(r.get('Binary (groups of 4)')).toBe('0100 0001 0100 0010');
    expect(r.get('Bits')).toBe('15');
    expect(r.get('As text')).toBe('AB');
    expect((await kv('65')).get('Character')).toBe('A');
    expect((await kv('0x1f')).has('Character')).toBe(false);
  });

  it('shows negative numbers with a sign', async () => {
    const r = await kv('-255');
    expect(r.get('Hex')).toBe('-0xff');
    expect(r.get('Binary')).toBe('-0b11111111');
  });

  it('lists the operands as written', async () => {
    const out = await run('0x0af0 - 0b11');
    const table = out.find((o) => o.type === 'table');
    expect(table && table.type === 'table' && table.rows).toEqual([
      ['0x0af0', '2800', '0xaf0', '0o5360', '0b101011110000'],
      ['0b11', '3', '0x3', '0o3', '0b11'],
    ]);
  });

  it('gives one labelled block per line', async () => {
    const out = await run('1 + 1\n0x10');
    expect(out.filter((o) => o.type === 'kv')).toHaveLength(2);
    expect(out[0]).toMatchObject({ label: '1 + 1 · Result' });
    const bad = await run('1 + 1\n3 +');
    expect(bad.some((o) => o.type === 'note' && o.level === 'error')).toBe(true);
  });
});

describe('errors', () => {
  const fails = async (input: string, re: RegExp, opts: Partial<Opts> = {}) => {
    const err = await run(input, opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect((err as Error).message).toMatch(re);
  };
  it('reports clear errors', async () => {
    await fails('1 / 0', /zero/i);
    await fails('5 % 0', /zero/i);
    await fails('1 + foo', /foo.*position 5/i);
    await fails('(1 + 2', /parenthes/i);
    await fails('1 + 2)', /parenthes/i);
    await fails('2 ** -1', /negative/i);
    await fails('2 ** 2000000', /too (big|large)|1,?000,?000/i);
    await fails('1 << 2000000', /1,?000,?000/);
    await fails('1 << -1', /negative/i);
    await fails('', /expression/i);
    await fails('0x', /0x/);
    await fails('1 +', /end/i);
    await fails('1 2', /position 3/);
  });
  it('bounds the input', async () => {
    await expect(run('1\n'.repeat(201))).rejects.toThrow(ToolError);
    await expect(run('1'.repeat(10_001))).rejects.toThrow(ToolError);
  });
});

describe('detect', () => {
  const score = (text: string) => tool.detect!({ text, bytes: new Uint8Array() })?.score ?? null;
  it('recognises expressions and short prefixed literals', () => {
    expect(score('0x0af0 − 0x09f0 = ?')).toBe(0.8);
    expect(score('0b1010 + 0o17 * 3')).toBe(0.8);
    expect(score('5 + 3')).toBe(0.8);
    expect(score('255&15')).toBe(0.8);
    expect(score('1<<4')).toBe(0.8);
    expect(score('0x0af0')).toBe(0.6);
    expect(score('0b1010')).toBe(0.6);
    expect(score('0o17')).toBe(0.6);
  });
  it('stays silent on everything else', () => {
    for (const s of [
      '2024-12-09',
      '10:30',
      '192.168.1.1',
      '06 12 34 56 78',
      '06-12-34-56-78',
      'deadbeef',
      '666c61677b6865787d',
      'SGVsbG8gd29ybGQ=',
      'hello world',
      'FTF{flag}',
      '42',
      '70 84 70 123',
      '-',
      '1.2.3',
      '10/12/2024',
      '0x' + 'f'.repeat(17),
      '0xzz',
      '',
    ]) {
      expect(score(s), s).toBeNull();
    }
  });
});
