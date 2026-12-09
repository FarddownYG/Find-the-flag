import { defineTool, select, toggle } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { bigintToBytes } from './number-base';
import {
  bitLength,
  collectLiterals,
  decimalForm,
  evaluate,
  exactQuotient,
  normalizeExpr,
  parse,
  tokenize,
  type BareBase,
  type Division,
  type Tok,
  type Width,
} from './_prog-calc';

const T = toolT('prog-calc');

const MAX_LINES = 200;
const MAX_CHARS = 10_000;

const signed = (n: bigint, prefix: string, base: number, pad = 0): string =>
  `${n < 0n ? '-' : ''}${prefix}${(n < 0n ? -n : n).toString(base).padStart(pad, '0')}`;

const group4 = (bits: string): string => {
  const padded = bits.padStart(Math.ceil(bits.length / 4) * 4, '0');
  return padded.replace(/(.{4})(?=.)/g, '$1 ');
};

type Kv = Extract<Output, { type: 'kv' }>;
type Table = Extract<Output, { type: 'table' }>;

function resultBlock(value: bigint, w: Width): Kv {
  const entries: [string, string][] = [];
  if (w.bits === null) {
    const bin = (value < 0n ? -value : value).toString(2);
    entries.push(
      [T('kv.decimal'), value.toString()],
      [T('kv.hex'), signed(value, '0x', 16)],
      [T('kv.octal'), signed(value, '0o', 8)],
      [T('kv.binary'), signed(value, '0b', 2)],
      [T('kv.binaryGrouped'), `${value < 0n ? '-' : ''}${group4(bin)}`],
      [T('kv.bits'), String(bitLength(value))],
    );
  } else {
    const u = BigInt.asUintN(w.bits, value);
    const s = BigInt.asIntN(w.bits, value);
    const bin = u.toString(2).padStart(w.bits, '0');
    entries.push(
      [T('kv.decimal'), value.toString()],
      [T('kv.hex'), `0x${u.toString(16).padStart(w.bits / 4, '0')}`],
      [T('kv.octal'), `0o${u.toString(8)}`],
      [T('kv.binary'), `0b${bin}`],
      [T('kv.binaryGrouped'), group4(bin)],
      [T('kv.bits'), String(w.bits)],
      [T('kv.unsigned'), u.toString()],
      [T('kv.signed'), s.toString()],
    );
  }
  const nonNegative = w.bits !== null ? BigInt.asUintN(w.bits, value) : value;
  if (nonNegative >= 0x20n && nonNegative <= 0x7en) {
    entries.push([T('kv.character'), String.fromCharCode(Number(nonNegative))]);
  }
  if (nonNegative > 0xffn) {
    const bytes = bigintToBytes(nonNegative);
    if (bytes.length >= 2 && bytes.every((b) => b >= 0x20 && b <= 0x7e)) {
      entries.push([T('kv.text'), String.fromCharCode(...bytes)]);
    }
  }
  return { type: 'kv', entries };
}

function operandsTable(literals: ReturnType<typeof collectLiterals>): Table {
  return {
    type: 'table',
    columns: [T('col.operand'), T('kv.decimal'), T('kv.hex'), T('kv.octal'), T('kv.binary')],
    rows: literals.map((l) => [
      l.text,
      l.value.toString(),
      `0x${l.value.toString(16)}`,
      `0o${l.value.toString(8)}`,
      `0b${l.value.toString(2)}`,
    ]),
  };
}

function evaluateLine(line: string, bare: BareBase, w: Width, prefix: string): Output[] {
  const src = normalizeExpr(line);
  const toks = tokenize(src, bare);
  const tree = parse(toks);
  const divisions: Division[] = [];
  const value = evaluate(tree, w, divisions);
  const label = (key: string) => (prefix ? `${prefix} · ${T(key)}` : T(key));
  const result = resultBlock(value, w);
  const out: Output[] = [{ ...result, label: label('label.result') }];
  out.push({
    type: 'text',
    label: label('label.inDecimal'),
    value: `${decimalForm(toks)} = ${value.toString()}`,
  });
  const seen = new Set<string>();
  for (const d of divisions) {
    const key = `${d.a}/${d.b}`;
    if (seen.has(key) || seen.size >= 5) continue;
    seen.add(key);
    out.push({
      type: 'note',
      level: 'info',
      text: T('note.division', {
        a: d.a.toString(),
        b: d.b.toString(),
        q: d.q.toString(),
        r: d.r.toString(),
        exact: exactQuotient(d.a, d.b),
      }),
    });
  }
  out.push({ ...operandsTable(collectLiterals(tree)), label: label('label.operands') });
  return out;
}

/** Operator tokens that are binary (preceded by a value) with their surrounding-space flag. */
function binaryOps(toks: Tok[]): { text: string; spaced: boolean }[] {
  const res: { text: string; spaced: boolean }[] = [];
  toks.forEach((tk, i) => {
    const prev = toks[i - 1];
    if (
      tk.kind === 'op' &&
      prev &&
      (prev.kind === 'num' || (prev.kind === 'paren' && prev.text === ')'))
    )
      res.push({ text: tk.text, spaced: tk.spaced });
  });
  return res;
}

export default defineTool({
  id: 'prog-calc',
  name: 'Programmer calculator',
  category: 'misc',
  description:
    'Calculate with hex, binary, octal and decimal numbers (+ - * / % ** << >> & | ^ ~), with 8/16/32/64-bit registers, and convert between bases.',
  tags: [
    'programmer calculator',
    'calculatrice programmeur',
    'calculatrice hexadécimale',
    'calculatrice hexa',
    'hex calculator',
    'hex to decimal',
    'hexadecimal to decimal',
    'hex to dec',
    'dec to hex',
    'binary to hex',
    'binary to decimal',
    'bin2dec',
    'dec2hex',
    'hex2dec',
    'base converter',
    'bitwise',
    'bit shift',
    'xor and or not',
    "two's complement",
    'complément à deux',
    'int32',
    'uint8',
    'overflow',
    'calcul hexa',
    'calculer en hexadécimal',
    'soustraction hexadécimale',
  ],
  input: 'text',
  live: true,
  placeholder: '0x0af0 - 0x09f0 = ?',
  options: {
    bare: toggle(
      'Bare numbers are',
      [
        { value: 'decimal', label: 'Decimal' },
        { value: 'hex', label: 'Hex' },
      ],
      'decimal',
      {
        hint: 'Numbers without a prefix: decimal, or hex (then af0 - 9f0 works). 0x / 0b / 0o prefixes, a trailing h (0AF0h) and a leading 0 as in 0755 (decimal, not octal) behave the same either way.',
      },
    ),
    width: select(
      'Width',
      [
        { value: 'unbounded', label: 'Unbounded' },
        { value: '8', label: '8 bits' },
        { value: '16', label: '16 bits' },
        { value: '32', label: '32 bits' },
        { value: '64', label: '64 bits' },
      ],
      'unbounded',
      { hint: 'A fixed width wraps every intermediate result like a C register.' },
    ),
    sign: toggle(
      'Signed',
      [
        { value: 'signed', label: 'Signed' },
        { value: 'unsigned', label: 'Unsigned' },
      ],
      'signed',
      { showIf: (v) => v.width !== 'unbounded' },
    ),
  },
  examples: [
    {
      label: 'Hex subtraction',
      input: '0x0af0 − 0x09f0 = ?',
      expect: '2800 - 2544 = 256',
    },
    { label: 'Hex to decimal', input: '0x0af0', expect: 'Decimal: 2800' },
    { label: 'Mixed bases', input: '0b1010 + 0o17 * 3', expect: '10 + 15 * 3 = 55' },
    {
      label: '32-bit overflow',
      input: '0xffffffff + 1',
      options: { width: '32', sign: 'unsigned' },
      expect: 'Decimal: 0',
    },
    {
      label: 'Two’s complement byte',
      input: '-1',
      options: { width: '8' },
      expect: 'Hex: 0xff',
    },
    { label: 'Bitwise mask', input: '~0x0f & 0xff', expect: '= 240' },
  ],
  detect({ text }) {
    const raw = text?.trim();
    if (!raw || raw.length > 200 || raw.includes('\n')) return null;
    let toks: Tok[];
    let literals;
    try {
      toks = tokenize(normalizeExpr(raw), 'decimal');
      const tree = parse(toks);
      evaluate(tree, { bits: null, signed: true }, []);
      literals = collectLiterals(tree);
    } catch (e) {
      if (e instanceof ToolError) return null;
      throw e;
    }
    const ops = binaryOps(toks);
    if (literals.length >= 2 && ops.length >= 1) {
      const prefixed = literals.some((l) => l.radixPrefix || l.text.startsWith("'"));
      const strong = ops.some((o) => ['*', '%', '**', '<<', '>>', '&', '|', '^'].includes(o.text));
      if (prefixed || strong || ops.some((o) => o.spaced))
        return { score: 0.8, reason: T('detect.expression') };
      return null;
    }
    if (literals.length === 1 && ops.length === 0) {
      const lit = literals[0]!;
      if (lit.radixPrefix && bitLength(lit.value) <= 64)
        return { score: 0.6, reason: T('detect.literal') };
    }
    return null;
  },
  run(input, { bare, width, sign }) {
    if (input.length > MAX_CHARS) throw new ToolError(T('error.tooLong', { max: MAX_CHARS }));
    const lines = input
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '');
    if (lines.length === 0) throw new ToolError(T('error.empty'));
    if (lines.length > MAX_LINES)
      throw new ToolError(T('error.tooMany', { n: lines.length, max: MAX_LINES }));
    const w: Width =
      width === 'unbounded'
        ? { bits: null, signed: true }
        : { bits: Number(width), signed: sign === 'signed' };
    if (lines.length === 1) return evaluateLine(lines[0]!, bare, w, '');
    const out: Output[] = [];
    for (const line of lines) {
      try {
        out.push(...evaluateLine(line, bare, w, line));
      } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        out.push({ type: 'note', level: 'error', text: `${line}: ${e.message}` });
      }
    }
    return out;
  },
});
