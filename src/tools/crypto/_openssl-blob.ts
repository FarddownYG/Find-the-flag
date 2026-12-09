/**
 * OpenSSL / CryptoJS passphrase blobs: `Salted__` + 8-byte salt + AES-CBC ciphertext, the format
 * `openssl enc -aes-256-cbc -a` and `CryptoJS.AES.encrypt(text, "passphrase")` both write.
 *
 * Two pieces, both reused by the symmetric tool and the JavaScript deobfuscator:
 *  - peelBase64: a blob is often base64 twice (or more) in CTF pages; peel every layer and say how
 *    many there were, so a single decode that stops on "U2FsdGVkX1…" text is never taken for bytes.
 *  - decryptSalted: EVP_BytesToKey (MD5 by default, as CryptoJS and openssl < 1.1.0) + AES-CBC,
 *    built on the symmetric tool's primitives, with the equivalent `openssl enc` command.
 */
import { isValidUtf8, toHex, utf8Decode, utf8Encode } from '../../lib/bytes';
import {
  ALGO_NAME,
  DERIVED_KEY,
  decryptData,
  evpBytesToKey,
  splitSalted,
  type Algo,
  type Hash,
  type PadStatus,
} from './_symmetric';

export {
  MAX_B64_LAYERS,
  SALTED_B64,
  isBase64Text,
  peelBase64,
  type Base64Peel,
} from '../../lib/base64-layers';

export interface SaltedOptions {
  /** EVP_BytesToKey digest: MD5 for CryptoJS and openssl < 1.1.0, SHA-256 for newer openssl. */
  hash?: Hash;
  algo?: Extract<Algo, 'aes-128' | 'aes-192' | 'aes-256'>;
}

export interface SaltedResult {
  salt: Uint8Array;
  key: Uint8Array;
  iv: Uint8Array;
  plaintext: Uint8Array;
  /** The plaintext as text when it is valid UTF-8, else null. */
  text: string | null;
  padding: PadStatus;
  hash: Hash;
  algo: Algo;
  /** The `openssl enc` line that does the same (base64 input). */
  command: string;
}

const OPENSSL_CIPHER: Record<string, string> = {
  'aes-128': 'aes-128-cbc',
  'aes-192': 'aes-192-cbc',
  'aes-256': 'aes-256-cbc',
};

/** Quote a passphrase for a POSIX shell. */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The openssl command line that decrypts the same blob with the same passphrase. */
export function opensslCommand(pass: string, hash: Hash, algo: Algo, layers: number): string {
  const base = `openssl enc -d -${OPENSSL_CIPHER[algo] ?? algo} -a -A -md ${hash} -pass pass:${shellQuote(pass)}`;
  // Each extra base64 layer is one more `base64 -d` before openssl reads its own.
  const pre =
    layers > 1 ? `${Array.from({ length: layers - 1 }, () => 'base64 -d').join(' | ')} | ` : '';
  return `${pre}${base}`;
}

/**
 * Decrypt a Salted__ blob (bytes, after every base64 layer) with a passphrase. Returns null when
 * the bytes have no Salted__ header. A wrong passphrase shows as a bad padding, never as a throw.
 */
export async function decryptSalted(
  blob: Uint8Array,
  pass: string,
  opts: SaltedOptions = {},
  layers = 1,
): Promise<SaltedResult | null> {
  const parts = splitSalted(blob);
  if (!parts) return null;
  const hash = opts.hash ?? 'md5';
  const algo = opts.algo ?? 'aes-256';
  const keyLen = DERIVED_KEY[algo];
  const stream = await evpBytesToKey(utf8Encode(pass), parts.salt, hash, keyLen + 16);
  const key = stream.slice(0, keyLen);
  const iv = stream.slice(keyLen, keyLen + 16);
  if (parts.body.length === 0 || parts.body.length % 16 !== 0) {
    return {
      salt: parts.salt,
      key,
      iv,
      plaintext: new Uint8Array(),
      text: null,
      padding: 'invalid',
      hash,
      algo,
      command: opensslCommand(pass, hash, algo, layers),
    };
  }
  const out = decryptData({
    algo,
    mode: 'cbc',
    key,
    iv,
    aad: new Uint8Array(),
    counter: 0,
    data: parts.body,
    padding: 'pkcs7',
  });
  return {
    salt: parts.salt,
    key,
    iv,
    plaintext: out.output,
    text: isValidUtf8(out.output) ? utf8Decode(out.output) : null,
    padding: out.padding,
    hash,
    algo,
    command: opensslCommand(pass, hash, algo, layers),
  };
}

/** Key, IV and salt as hex, for a trace a person can redo by hand. */
export function describeSalted(r: SaltedResult): [string, string][] {
  return [
    ['cipher', `${ALGO_NAME[r.algo]} CBC`],
    ['KDF', `EVP_BytesToKey (${r.hash.toUpperCase()}, 1 iteration)`],
    ['salt', toHex(r.salt)],
    ['key', toHex(r.key)],
    ['iv', toHex(r.iv)],
  ];
}
