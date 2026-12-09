import { describe, expect, it } from 'vitest';
import { fromHex, utf8Encode } from '../../lib/bytes';
import {
  buildPaTsEnc,
  defaultSalt,
  encryptKrb5pa,
  initPrimitives,
  nfold,
  parsePaTimestamp,
  verifyKrb5pa,
} from './_krb5-crypt';

// hashcat example hashes (public documentation), password "hashcat".
const AES256 =
  '96c289009b05181bfd32062962740b1b1ce5f74eb12e0266cde74e81094661addab08c0c1a178882c91a0ed89ae4e0e68d2820b9cce69770';
const AES128 =
  'a17776abe5383236c58582f515843e029ecbff43706d177651b7b6cdb2713b17597ddb35b1c9c470c281589fd1d51cca125414d19e40e333';
const SALT = defaultSalt('HASHCATDOMAIN.COM', 'hashcat');

describe('Kerberos crypto', () => {
  it('n-folds per RFC 3961 (the "kerberos" 64-bit vector)', () => {
    // RFC 3961 Appendix A.1: 64-fold("012345") = be073d2e...
    expect(
      [...nfold(utf8Encode('012345'), 8)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    ).toBe('be072631276b1955');
  });

  it('verifies hashcat example 19900 (AES256) with the right password only', async () => {
    const p = await initPrimitives();
    expect((await verifyKrb5pa(p, 18, 'hashcat', SALT, fromHex(AES256))).ok).toBe(true);
    expect((await verifyKrb5pa(p, 18, 'wrongpass', SALT, fromHex(AES256))).ok).toBe(false);
  });

  it('verifies hashcat example 19800 (AES128) with the right password only', async () => {
    const p = await initPrimitives();
    expect((await verifyKrb5pa(p, 17, 'hashcat', SALT, fromHex(AES128))).ok).toBe(true);
    expect((await verifyKrb5pa(p, 17, 'nope', SALT, fromHex(AES128))).ok).toBe(false);
  });

  it('round-trips RC4 (etype 23) encrypt → verify and recovers the timestamp', async () => {
    const p = await initPrimitives();
    const ts = 1700000123;
    const body = buildPaTsEnc(ts);
    const conf = new Uint8Array(16).map((_, i) => (i * 11 + 5) & 0xff);
    const cipher = await encryptKrb5pa(p, 23, 's3cr3t', 'EXAMPLE.COMuser', body, conf);
    const v = await verifyKrb5pa(p, 23, 's3cr3t', 'EXAMPLE.COMuser', cipher);
    expect(v.ok).toBe(true);
    expect(parsePaTimestamp(v.plaintext!)).toBe(ts);
    expect((await verifyKrb5pa(p, 23, 'other', 'EXAMPLE.COMuser', cipher)).ok).toBe(false);
  });

  it('round-trips AES256 encrypt → verify with a non-block-aligned timestamp', async () => {
    const p = await initPrimitives();
    const body = buildPaTsEnc(1699999999);
    const conf = new Uint8Array(16).fill(9);
    const cipher = await encryptKrb5pa(p, 18, 'pw', 'EXAMPLE.COMuser', body, conf);
    const v = await verifyKrb5pa(p, 18, 'pw', 'EXAMPLE.COMuser', cipher);
    expect(v.ok).toBe(true);
    expect(parsePaTimestamp(v.plaintext!)).toBe(1699999999);
  });
});
