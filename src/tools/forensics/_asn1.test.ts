import { describe, expect, it } from 'vitest';
import { childAt, derInteger, oidToString, parseDer } from './_asn1';

// SEQUENCE { INTEGER 0x0102, OID 1.2.840.113549.1.1.1 }
const SEQ = Uint8Array.from([
  0x30, 0x0f, 0x02, 0x02, 0x01, 0x02, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01,
  0x01,
]);

describe('DER parser', () => {
  it('parses a SEQUENCE of INTEGER + OID', () => {
    const n = parseDer(SEQ);
    expect(n.tag).toBe(0x10);
    expect(n.cls).toBe(0);
    expect(n.constructed).toBe(true);
    expect(n.headerLen).toBe(2);
    expect(n.length).toBe(15);
    expect(n.start).toBe(0);
    expect(n.end).toBe(SEQ.length);
    expect(n.children).toHaveLength(2);
    expect(childAt(n, 0).tag).toBe(0x02);
    expect(derInteger(childAt(n, 0))).toBe(0x0102n);
    expect(childAt(n, 1).tag).toBe(0x06);
    expect(oidToString(childAt(n, 1).content)).toBe('1.2.840.113549.1.1.1');
  });

  it('drops the sign octet of INTEGER and supports an offset', () => {
    const buf = Uint8Array.from([0xff, 0x02, 0x02, 0x00, 0xff]);
    const n = parseDer(buf, 1);
    expect(n.start).toBe(1);
    expect(n.end).toBe(5);
    expect(derInteger(n)).toBe(255n);
  });

  it('handles long-form lengths', () => {
    const buf = new Uint8Array(3 + 200);
    buf.set([0x04, 0x81, 0xc8]);
    buf.fill(0xab, 3);
    const n = parseDer(buf);
    expect(n.tag).toBe(0x04);
    expect(n.headerLen).toBe(3);
    expect(n.length).toBe(200);
    expect(n.content).toHaveLength(200);
    const buf2 = new Uint8Array(4 + 300);
    buf2.set([0x04, 0x82, 0x01, 0x2c]);
    expect(parseDer(buf2).length).toBe(300);
  });

  it('decodes context-specific tags', () => {
    const n = parseDer(Uint8Array.from([0xa0, 0x03, 0x02, 0x01, 0x02]));
    expect(n.cls).toBe(2);
    expect(n.tag).toBe(0);
    expect(n.constructed).toBe(true);
    expect(derInteger(childAt(n, 0))).toBe(2n);
  });

  it('rejects truncated, indefinite and inconsistent input', () => {
    expect(() => parseDer(new Uint8Array(0))).toThrow(/truncated/);
    expect(() => parseDer(Uint8Array.from([0x04, 0x05, 0x01]))).toThrow(/overruns/);
    expect(() => parseDer(Uint8Array.from([0x30, 0x80, 0x00, 0x00]))).toThrow(/indefinite/);
    expect(() => parseDer(Uint8Array.from([0x04, 0x82, 0x01]))).toThrow(/truncated/);
    expect(() => parseDer(Uint8Array.from([0x30, 0x03, 0x02, 0x05, 0x01]))).toThrow(/overruns/);
  });

  it('decodes OIDs with multi-byte arcs', () => {
    expect(oidToString(Uint8Array.from([0x55, 0x04, 0x03]))).toBe('2.5.4.3');
    expect(oidToString(Uint8Array.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]))).toBe(
      '1.2.840.10045.2.1',
    );
    expect(() => oidToString(Uint8Array.from([0x2a, 0x86]))).toThrow(/truncated/);
  });
});
