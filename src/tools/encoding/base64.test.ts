import { describe, expect, it } from 'vitest';
import base64 from './base64';

const sample = (text: string) => ({ text, bytes: new TextEncoder().encode(text) });

describe('base64 detect', () => {
  it('suggests real Base64', () => {
    expect(base64.detect!(sample('ZmxhZ3tiYXNlNjR9'))?.score).toBe(0.8);
    expect(base64.detect!(sample('SGVsbG8gd29ybGQ='))?.score).toBe(0.8);
  });

  it('leaves lists of numbers and 0/1 bits to the other tools', () => {
    expect(base64.detect!(sample('106 124 106 173 157 143 164 141 154 175'))).toBeNull();
    expect(base64.detect!(sample('70 84 70 123 100 101 99 125'))).toBeNull();
    expect(base64.detect!(sample('01000110 01010100 01000110'))).toBeNull();
    expect(
      base64.detect!(sample('2511413510842060413510119088141712512283210298218286115709')),
    ).toBeNull();
  });
});

describe('base64 pasted input', () => {
  const run = (text: string) =>
    base64.run(sample(text), { mode: 'decode', alphabet: 'std', pad: true }) as {
      type: string;
      value?: Uint8Array;
      level?: string;
    }[];

  it('reads a data: URI copied from a page', () => {
    // base64.b64encode(b'flag{data_uri}') in Python
    const out = run('data:text/plain;base64,ZmxhZ3tkYXRhX3VyaX0=');
    expect(new TextDecoder().decode(out[0]!.value)).toBe('flag{data_uri}');
  });

  it('warns when a left-over character shows the input is cut', () => {
    // Python refuses "Zm9vY": 1 more than a multiple of 4.
    expect(run('Zm9vY').some((o) => o.level === 'warn')).toBe(true);
    expect(run('Zm9v').some((o) => o.level === 'warn')).toBe(false);
    expect(run('Zm9vYg').some((o) => o.level === 'warn')).toBe(false);
  });
});
