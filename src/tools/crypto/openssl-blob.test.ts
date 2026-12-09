import { describe, expect, it } from 'vitest';
import { toBase64, utf8Encode } from '../../lib/bytes';
import { SALTED_B64, decryptSalted, peelBase64 } from './_openssl-blob';

// Oracles made with the openssl CLI (independent of this code), fake flags only:
//   printf 'FTF{double_b64_salted}' | openssl enc -aes-256-cbc -md md5 -a -A -pass pass:'example.org1337-2026'
//   printf 'FTF{sha256_kdf}' | openssl enc -aes-128-cbc -md sha256 -a -A -pass pass:'k3y'
const MD5_BLOB = 'U2FsdGVkX18rCptgwG1P+uLL9/6RJIkh2ziLpVq7NcqZ7conxnIiXKhSf7iDsRzf';
const SHA256_BLOB = 'U2FsdGVkX18iuX7ruSh7GXEJZWem9zeZRXpOB3kB5HA=';
const PASS = 'example.org1337-2026';
const b64 = (s: string): string => toBase64(utf8Encode(s));

describe('peelBase64', () => {
  it('peels a double base64 blob twice and finds Salted__', () => {
    const p = peelBase64(b64(MD5_BLOB));
    expect(p.layers).toHaveLength(3);
    expect(p.layers[1]).toBe(MD5_BLOB);
    expect(p.salted).toBe(true);
  });

  it('a single decode of a double blob is NOT taken for Salted__ bytes', () => {
    const once = peelBase64(b64(MD5_BLOB), 1);
    expect(once.salted).toBe(false);
    expect(once.limited).toBe(true);
    expect(once.layers[1]!.startsWith(SALTED_B64)).toBe(true);
  });

  it('leaves plain text and non-base64 alone', () => {
    expect(peelBase64('hello world').layers).toHaveLength(1);
    expect(peelBase64('FTF{x}').salted).toBe(false);
  });

  it('stops on binary after one layer', () => {
    const p = peelBase64(MD5_BLOB);
    expect(p.layers).toHaveLength(2);
    expect(p.salted).toBe(true);
  });
});

describe('decryptSalted', () => {
  it('EVP MD5 + AES-256-CBC, like openssl -md md5 and CryptoJS', async () => {
    const p = peelBase64(b64(MD5_BLOB));
    const r = await decryptSalted(p.bytes, PASS, {}, p.layers.length - 1);
    expect(r?.text).toBe('FTF{double_b64_salted}');
    expect(r?.padding).toBe('valid');
    expect(r?.command).toBe(
      `base64 -d | openssl enc -d -aes-256-cbc -a -A -md md5 -pass pass:'${PASS}'`,
    );
  });

  it('EVP SHA-256 + AES-128-CBC', async () => {
    const r = await decryptSalted(peelBase64(SHA256_BLOB).bytes, 'k3y', {
      hash: 'sha256',
      algo: 'aes-128',
    });
    expect(r?.text).toBe('FTF{sha256_kdf}');
  });

  it('a wrong passphrase is a bad padding, not a result', async () => {
    const r = await decryptSalted(peelBase64(MD5_BLOB).bytes, 'wrong');
    expect(r?.padding).not.toBe('valid');
  });

  it('no Salted__ header: null', async () => {
    expect(await decryptSalted(utf8Encode('not a blob at all!'), PASS)).toBeNull();
  });
});
