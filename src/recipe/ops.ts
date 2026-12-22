/**
 * The built-in operations of the recipe workshop. Every one is an ADAPTER: it maps typed
 * parameters onto a primitive FTF already has (lib/, tools/…) and returns its result. No
 * encoding, cipher or parser is re-implemented here; where a tool keeps its logic inside run(),
 * `fromTool` calls that run() and takes its text output.
 *
 * Text-in operations read their input as UTF-8. Operations that return a string produce its
 * UTF-8 bytes; the workshop shows them as text.
 */
import { gzipSync, deflateSync, zlibSync } from 'fflate';
import { buildFlagRegex, findFlags } from '../core/flags';
import { ToolError } from '../core/errors';
import type { AnyTool } from '../core/types';
import {
  fromBase64,
  isValidUtf8,
  latin1Decode,
  latin1Encode,
  toBase64,
  utf8Decode,
} from '../lib/bytes';
import { identify } from '../lib/signatures';
import { autoDecode } from '../tools/encoding/auto-decode';
import { base32Decode, base32Encode } from '../tools/encoding/base32';
import { base45Decode, base45Encode } from '../tools/encoding/base45';
import { base58Decode, base58Encode } from '../tools/encoding/base58';
import { base62Decode, base62Encode } from '../tools/encoding/base62';
import { base85Decode, base85Encode } from '../tools/encoding/base85';
import { base91Decode, base91Encode } from '../tools/encoding/base91';
import { binaryDecode, binaryEncode } from '../tools/encoding/binary';
import { charcodeDecodeBytes, charcodeEncode } from '../tools/encoding/charcode';
import { hexDecode, hexEncode } from '../tools/encoding/hex';
import { htmlDecodeBytes, htmlEncode } from '../tools/encoding/html-entities';
import { inflateCapped, type InflateKind } from '../tools/encoding/_inflate';
import { morseDecode, morseEncode } from '../tools/encoding/morse';
import { qpDecode, qpEncode } from '../tools/encoding/quoted-printable';
import { unicodeEscape, unicodeUnescapeBytes } from '../tools/encoding/unicode-escape';
import { urlDecode, urlEncode } from '../tools/encoding/url';
import { affineDecrypt, affineEncrypt } from '../tools/crypto/affine';
import { atbash } from '../tools/crypto/atbash';
import { rotate } from '../tools/crypto/caesar';
import { ALGOS as HASH_ALGOS } from '../tools/crypto/hash';
import { parseLetterKey } from '../tools/crypto/_classical';
import { rc4 } from '../tools/crypto/_rc4';
import {
  decryptData,
  deriveStream,
  encryptData,
  MAX_DERIVED,
  parseField,
  splitKeyIv,
  splitSalted,
  type Algo,
  type Hash,
  type Mode,
} from '../tools/crypto/_symmetric';
import { vigenereTransform } from '../tools/crypto/vigenere';
import { parseKey, xorBytes } from '../tools/crypto/xor';
import { shannon } from '../tools/forensics/entropy';
import { findStrings } from '../tools/forensics/strings';
import textTransform from '../tools/misc/text-transform';
import { defineOp, type AnyOp } from './types';

const text = (b: Uint8Array): string => utf8Decode(b);

/**
 * A substitution of ASCII characters: other bytes go through untouched. Read as UTF-8, binary data
 * (a file under ROT13...) would have its high bytes replaced by U+FFFD without a word.
 */
const onAscii = (b: Uint8Array, fn: (s: string) => string): string | Uint8Array =>
  isValidUtf8(b) ? fn(utf8Decode(b)) : latin1Encode(fn(latin1Decode(b)));

/** Base64 with the URL-safe alphabet (RFC 4648 §5); lib/bytes reads both alphabets. */
const B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Run a tool whose logic lives in its run() and keep its first text output. Options not given
 * take the tool's defaults.
 */
async function fromTool(
  tool: AnyTool,
  input: string,
  options: Record<string, unknown>,
): Promise<string> {
  const defaults: Record<string, unknown> = {};
  for (const [k, spec] of Object.entries(tool.options ?? {})) defaults[k] = spec.default;
  const outputs = await tool.run(input as never, { ...defaults, ...options } as never);
  for (const o of outputs) if (o.type === 'text') return o.value;
  for (const o of outputs)
    if (o.type === 'note' && o.level === 'error') throw new ToolError(o.text);
  throw new ToolError(`${tool.name}: no text output`);
}

const transform = textTransform as unknown as AnyTool;
const textOp = (id: string, name: string, description: string, op: string): AnyOp =>
  defineOp({
    id,
    name,
    category: 'text',
    description,
    params: {},
    run: (input) => fromTool(transform, text(input), { op }),
  });

const hashNames = HASH_ALGOS.map((a) => a.name);

/** Decompressed size a recipe accepts (the tools' 4 MiB zip-bomb guard is for previews). */
const INFLATE_MAX = 64 * 1024 * 1024;

function inflateOp(id: string, name: string, kind: InflateKind, description: string): AnyOp {
  return defineOp({
    id,
    name,
    category: 'compression',
    description,
    params: {},
    run(input) {
      const out = inflateCapped(input, kind, INFLATE_MAX);
      if (!out) {
        throw new ToolError(
          `${name}: not valid ${kind} data, or over ${INFLATE_MAX >> 20} MiB once decompressed`,
        );
      }
      return out;
    },
  });
}

const SYM_ALGOS = ['aes-128', 'aes-192', 'aes-256', 'des', '3des', 'chacha20'] as const;
const SYM_MODES = ['cbc', 'ecb', 'ctr', 'cfb', 'ofb', 'gcm'] as const;
const FIELD = ['hex', 'base64', 'text'] as const;
const PADDINGS = ['pkcs7', 'zero', 'none'] as const;

const symParams = {
  algo: { type: 'select', label: 'Algorithm', choices: SYM_ALGOS, default: 'aes-128' },
  mode: { type: 'select', label: 'Mode', choices: SYM_MODES, default: 'cbc' },
  key: { type: 'text', label: 'Key', default: '' },
  keyFormat: { type: 'select', label: 'Key format', choices: FIELD, default: 'hex' },
  iv: { type: 'text', label: 'IV / nonce', default: '' },
  ivFormat: { type: 'select', label: 'IV format', choices: FIELD, default: 'hex' },
  padding: { type: 'select', label: 'Padding', choices: PADDINGS, default: 'pkcs7' },
} as const;

export const BUILTIN_OPS: readonly AnyOp[] = [
  // ---------------------------------------------------------------- encoding
  defineOp({
    id: 'from-base64',
    name: 'From Base64',
    category: 'encoding',
    description: 'Base64 (standard or URL-safe, padding optional) to bytes.',
    params: {},
    run: (input) => fromBase64(text(input)),
  }),
  defineOp({
    id: 'to-base64',
    name: 'To Base64',
    category: 'encoding',
    description: 'Bytes to Base64.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['standard', 'url'],
        default: 'standard',
      },
      pad: { type: 'bool', label: 'Padding', default: true },
    },
    run: (input, p) =>
      p.alphabet === 'url' ? toBase64(input, B64_URL, p.pad) : toBase64(input, undefined, p.pad),
  }),
  defineOp({
    id: 'from-hex',
    name: 'From Hex',
    category: 'encoding',
    description: 'Hex to bytes; spaces, colons, 0x and \\x prefixes are ignored.',
    params: {},
    run: (input) => hexDecode(text(input)),
  }),
  defineOp({
    id: 'to-hex',
    name: 'To Hex',
    category: 'encoding',
    description: 'Bytes to hexadecimal.',
    params: {
      separator: {
        type: 'select',
        label: 'Separator',
        choices: ['none', 'space', 'colon', 'comma', 'x', '0x', 'c'],
        default: 'none',
      },
      upper: { type: 'bool', label: 'Upper case', default: false },
    },
    run: (input, p) => hexEncode(input, p.separator, p.upper),
  }),
  defineOp({
    id: 'from-base32',
    name: 'From Base32',
    category: 'encoding',
    description: 'Base32 (RFC 4648, extended hex or Crockford) to bytes.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['std', 'hex', 'crockford'],
        default: 'std',
      },
    },
    run: (input, p) => base32Decode(text(input), p.alphabet),
  }),
  defineOp({
    id: 'to-base32',
    name: 'To Base32',
    category: 'encoding',
    description: 'Bytes to Base32.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['std', 'hex', 'crockford'],
        default: 'std',
      },
    },
    run: (input, p) => base32Encode(input, p.alphabet),
  }),
  defineOp({
    id: 'from-base58',
    name: 'From Base58',
    category: 'encoding',
    description: 'Base58 (Bitcoin, Flickr or Ripple alphabet) to bytes.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['bitcoin', 'flickr', 'ripple'],
        default: 'bitcoin',
      },
    },
    run: (input, p) => base58Decode(text(input).trim(), p.alphabet),
  }),
  defineOp({
    id: 'to-base58',
    name: 'To Base58',
    category: 'encoding',
    description: 'Bytes to Base58.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['bitcoin', 'flickr', 'ripple'],
        default: 'bitcoin',
      },
    },
    run: (input, p) => base58Encode(input, p.alphabet),
  }),
  defineOp({
    id: 'from-base62',
    name: 'From Base62',
    category: 'encoding',
    description: 'Base62 to bytes.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['digitsUpper', 'digitsLower', 'lettersFirst'],
        default: 'digitsUpper',
      },
    },
    run: (input, p) => base62Decode(text(input).trim(), p.alphabet),
  }),
  defineOp({
    id: 'to-base62',
    name: 'To Base62',
    category: 'encoding',
    description: 'Bytes to Base62.',
    params: {
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['digitsUpper', 'digitsLower', 'lettersFirst'],
        default: 'digitsUpper',
      },
    },
    run: (input, p) => base62Encode(input, p.alphabet),
  }),
  defineOp({
    id: 'from-base85',
    name: 'From Base85',
    category: 'encoding',
    description: 'Ascii85, Z85 or RFC 1924 Base85 to bytes.',
    params: {
      variant: {
        type: 'select',
        label: 'Variant',
        choices: ['ascii85', 'z85', 'rfc1924'],
        default: 'ascii85',
      },
    },
    run: (input, p) => base85Decode(text(input), p.variant),
  }),
  defineOp({
    id: 'to-base85',
    name: 'To Base85',
    category: 'encoding',
    description: 'Bytes to Base85.',
    params: {
      variant: {
        type: 'select',
        label: 'Variant',
        choices: ['ascii85', 'z85', 'rfc1924'],
        default: 'ascii85',
      },
    },
    run: (input, p) => base85Encode(input, p.variant),
  }),
  defineOp({
    id: 'from-base91',
    name: 'From Base91',
    category: 'encoding',
    description: 'basE91 to bytes.',
    params: {},
    run: (input) => base91Decode(text(input)),
  }),
  defineOp({
    id: 'to-base91',
    name: 'To Base91',
    category: 'encoding',
    description: 'Bytes to basE91.',
    params: {},
    run: (input) => base91Encode(input),
  }),
  defineOp({
    id: 'from-base45',
    name: 'From Base45',
    category: 'encoding',
    description: 'Base45 (RFC 9285, QR codes) to bytes.',
    params: {},
    run: (input) => base45Decode(text(input).trim()),
  }),
  defineOp({
    id: 'to-base45',
    name: 'To Base45',
    category: 'encoding',
    description: 'Bytes to Base45.',
    params: {},
    run: (input) => base45Encode(input),
  }),
  defineOp({
    id: 'from-binary',
    name: 'From Binary',
    category: 'encoding',
    description: 'Groups of 8 (or 7) bits to bytes.',
    params: {
      width: { type: 'select', label: 'Bits per byte', choices: ['8', '7'], default: '8' },
    },
    run: (input, p) => binaryDecode(text(input), p.width === '7' ? 7 : 8),
  }),
  defineOp({
    id: 'to-binary',
    name: 'To Binary',
    category: 'encoding',
    description: 'Bytes to bits.',
    params: {
      width: { type: 'select', label: 'Bits per byte', choices: ['8', '7'], default: '8' },
    },
    run: (input, p) => binaryEncode(input, p.width === '7' ? 7 : 8),
  }),
  defineOp({
    id: 'from-charcode',
    name: 'From Charcode',
    category: 'encoding',
    description: 'Numbers (decimal, hex or octal) to characters.',
    params: {
      base: { type: 'select', label: 'Base', choices: ['dec', 'hex', 'oct'], default: 'dec' },
    },
    run: (input, p) => charcodeDecodeBytes(text(input), p.base),
  }),
  defineOp({
    id: 'to-charcode',
    name: 'To Charcode',
    category: 'encoding',
    description: 'Characters to their code points.',
    params: {
      base: { type: 'select', label: 'Base', choices: ['dec', 'hex', 'oct'], default: 'dec' },
      separator: {
        type: 'select',
        label: 'Separator',
        choices: ['space', 'comma', 'comma-space', 'newline'],
        default: 'space',
      },
    },
    run: (input, p) => charcodeEncode(text(input), p.base, p.separator),
  }),
  defineOp({
    id: 'url-decode',
    name: 'URL Decode',
    category: 'encoding',
    description: 'Percent-escapes to bytes.',
    params: {
      plus: { type: 'bool', label: '+ is a space', default: false },
      repeat: { type: 'bool', label: 'Repeat until stable', default: false },
    },
    run: (input, p) => urlDecode(text(input), p.plus, p.repeat).bytes,
  }),
  defineOp({
    id: 'url-encode',
    name: 'URL Encode',
    category: 'encoding',
    description: 'Text to percent-escapes.',
    params: {
      scope: {
        type: 'select',
        label: 'Escape',
        choices: ['component', 'uri', 'reserved', 'all'],
        default: 'component',
      },
      plus: { type: 'bool', label: 'Space as +', default: false },
    },
    // Bytes that are not text are escaped one by one: ff is %FF, not an escaped U+FFFD.
    run: (input, p) =>
      isValidUtf8(input)
        ? urlEncode(text(input), p.scope, p.plus)
        : latin1Decode(input).replace(/[\0-\x7f]+|[^\0-\x7f]/g, (s) =>
            s < '\x80'
              ? urlEncode(s, p.scope, p.plus)
              : `%${s.charCodeAt(0).toString(16).toUpperCase()}`,
          ),
  }),
  defineOp({
    id: 'html-decode',
    name: 'HTML Entity Decode',
    category: 'encoding',
    description: '&amp;, &#65;, &#x41; to characters.',
    params: {},
    run: (input) => htmlDecodeBytes(text(input)),
  }),
  defineOp({
    id: 'html-encode',
    name: 'HTML Entity Encode',
    category: 'encoding',
    description: 'Characters to HTML entities.',
    params: {
      scope: {
        type: 'select',
        label: 'Escape',
        choices: ['special', 'nonascii', 'all'],
        default: 'nonascii',
      },
      format: {
        type: 'select',
        label: 'Format',
        choices: ['named', 'decimal', 'hex'],
        default: 'named',
      },
    },
    run: (input, p) => htmlEncode(text(input), p.scope, p.format),
  }),
  defineOp({
    id: 'unicode-unescape',
    name: 'Unescape Unicode',
    category: 'encoding',
    description: '\\u0041, \\x41, %u0041, U+0041 to characters.',
    params: {},
    run: (input) => unicodeUnescapeBytes(text(input)),
  }),
  defineOp({
    id: 'unicode-escape',
    name: 'Escape Unicode',
    category: 'encoding',
    description: 'Characters to escapes.',
    params: {
      style: {
        type: 'select',
        label: 'Style',
        choices: ['u', 'u-brace', 'x', 'U', 'percent-u', 'uplus', 'octal'],
        default: 'u',
      },
      scope: { type: 'select', label: 'Escape', choices: ['nonascii', 'all'], default: 'nonascii' },
    },
    run: (input, p) => unicodeEscape(text(input), p.style, p.scope),
  }),
  defineOp({
    id: 'qp-decode',
    name: 'From Quoted-Printable',
    category: 'encoding',
    description: 'MIME quoted-printable to bytes.',
    params: {},
    run: (input) => qpDecode(text(input)).bytes,
  }),
  defineOp({
    id: 'qp-encode',
    name: 'To Quoted-Printable',
    category: 'encoding',
    description: 'Bytes to MIME quoted-printable.',
    params: {},
    run: (input) => qpEncode(input),
  }),
  defineOp({
    id: 'from-morse',
    name: 'From Morse',
    category: 'encoding',
    description: 'Dots and dashes to text.',
    params: {},
    run: (input) => morseDecode(text(input)).text,
  }),
  defineOp({
    id: 'to-morse',
    name: 'To Morse',
    category: 'encoding',
    description: 'Text to Morse code.',
    params: {},
    run: (input) => morseEncode(text(input)).text,
  }),

  // ------------------------------------------------------------------ crypto
  defineOp({
    id: 'xor',
    name: 'XOR',
    category: 'crypto',
    description: 'XOR with a repeating key.',
    params: {
      key: { type: 'text', label: 'Key', default: '' },
      format: {
        type: 'select',
        label: 'Key format',
        choices: ['text', 'hex', 'decimal'],
        default: 'hex',
      },
    },
    run: (input, p) => xorBytes(input, parseKey(p.key, p.format)),
  }),
  defineOp({
    id: 'rot',
    name: 'ROT13 / Caesar',
    category: 'crypto',
    description: 'Shift letters (and digits) by N.',
    params: {
      shift: { type: 'number', label: 'Shift', default: 13, min: -93, max: 93 },
      alphabet: {
        type: 'select',
        label: 'Alphabet',
        choices: ['letters', 'alnum'],
        default: 'letters',
      },
    },
    run: (input, p) => onAscii(input, (s) => rotate(s, Math.trunc(p.shift), p.alphabet)),
  }),
  defineOp({
    id: 'rot47',
    name: 'ROT47',
    category: 'crypto',
    description: 'Rotate printable ASCII (! to ~) by 47.',
    params: {},
    run: (input) => onAscii(input, (s) => rotate(s, 47, 'rot47')),
  }),
  defineOp({
    id: 'atbash',
    name: 'Atbash',
    category: 'crypto',
    description: 'Mirror the alphabet (A↔Z).',
    params: {},
    run: (input) => onAscii(input, atbash),
  }),
  defineOp({
    id: 'vigenere',
    name: 'Vigenère',
    category: 'crypto',
    description: 'Vigenère, Beaufort or autokey with a letter key.',
    params: {
      mode: { type: 'select', label: 'Mode', choices: ['decrypt', 'encrypt'], default: 'decrypt' },
      key: { type: 'text', label: 'Key', default: '' },
      variant: {
        type: 'select',
        label: 'Variant',
        choices: ['vigenere', 'beaufort', 'autokey'],
        default: 'vigenere',
      },
    },
    run: (input, p) =>
      vigenereTransform(text(input), parseLetterKey(p.key), p.variant, p.mode === 'decrypt'),
  }),
  defineOp({
    id: 'affine',
    name: 'Affine',
    category: 'crypto',
    description: 'E(x) = a·x + b mod 26.',
    params: {
      mode: { type: 'select', label: 'Mode', choices: ['decrypt', 'encrypt'], default: 'decrypt' },
      a: { type: 'number', label: 'a', default: 5, min: 1, max: 25 },
      b: { type: 'number', label: 'b', default: 8, min: 0, max: 25 },
    },
    run: (input, p) =>
      p.mode === 'decrypt'
        ? affineDecrypt(text(input), p.a, p.b)
        : affineEncrypt(text(input), p.a, p.b),
  }),
  defineOp({
    id: 'rc4',
    name: 'RC4',
    category: 'crypto',
    description: 'RC4 stream cipher (encrypts and decrypts).',
    params: {
      key: { type: 'text', label: 'Key', default: '' },
      format: {
        type: 'select',
        label: 'Key format',
        choices: ['text', 'hex', 'decimal'],
        default: 'text',
      },
    },
    run: (input, p) => rc4(parseKey(p.key, p.format), input),
  }),
  defineOp({
    id: 'block-decrypt',
    name: 'Block Cipher Decrypt',
    category: 'crypto',
    description: 'AES, DES, 3DES or ChaCha20 with a raw key and IV.',
    params: symParams,
    run(input, p) {
      return decryptData({
        algo: p.algo,
        mode: p.mode,
        key: parseField(p.key, p.keyFormat, 'key'),
        iv: parseField(p.iv, p.ivFormat, 'iv'),
        aad: new Uint8Array(),
        counter: 0,
        padding: p.padding,
        data: input,
      }).output;
    },
  }),
  defineOp({
    id: 'block-encrypt',
    name: 'Block Cipher Encrypt',
    category: 'crypto',
    description: 'AES, DES, 3DES or ChaCha20 with a raw key and IV.',
    params: symParams,
    run(input, p) {
      return encryptData({
        algo: p.algo,
        mode: p.mode,
        key: parseField(p.key, p.keyFormat, 'key'),
        iv: parseField(p.iv, p.ivFormat, 'iv'),
        aad: new Uint8Array(),
        counter: 0,
        padding: p.padding,
        data: input,
      }).output;
    },
  }),
  defineOp({
    id: 'openssl-decrypt',
    name: 'Passphrase Decrypt (CryptoJS / OpenSSL)',
    category: 'crypto',
    description: '"Salted__" data from CryptoJS.AES.encrypt or openssl enc (EVP_BytesToKey).',
    params: {
      passphrase: { type: 'text', label: 'Passphrase', default: '' },
      algo: {
        type: 'select',
        label: 'Algorithm',
        choices: ['aes-256', 'aes-192', 'aes-128', 'des', '3des'],
        default: 'aes-256',
      },
      hash: {
        type: 'select',
        label: 'Digest',
        choices: ['md5', 'sha256', 'sha1', 'sha512'],
        default: 'md5',
      },
    },
    async run(input, p) {
      const salted = splitSalted(input);
      if (!salted) {
        throw new ToolError(
          'No "Salted__" header: CryptoJS output is Base64, add From Base64 before this step.',
        );
      }
      const algo: Algo = p.algo;
      const mode: Mode = 'cbc';
      const d = { kdf: 'openssl' as const, hash: p.hash as Hash, iterations: 1, salt: salted.salt };
      const stream = await deriveStream(d, parseField(p.passphrase, 'text', 'key'), MAX_DERIVED);
      const { key, iv } = splitKeyIv(d, stream, algo, mode);
      return decryptData({
        algo,
        mode,
        key,
        iv: iv ?? new Uint8Array(),
        aad: new Uint8Array(),
        counter: 0,
        padding: 'pkcs7',
        data: salted.body,
      }).output;
    },
  }),
  defineOp({
    id: 'hash',
    name: 'Hash',
    category: 'crypto',
    description: 'MD5, SHA-1, SHA-2, SHA-3, BLAKE, CRC32… as hex.',
    params: {
      algo: { type: 'select', label: 'Algorithm', choices: hashNames, default: 'SHA-256' },
    },
    async run(input, p) {
      const algo = HASH_ALGOS.find((a) => a.name === p.algo);
      if (!algo) throw new ToolError(`Unknown hash: ${p.algo}`);
      return algo.run(input);
    },
  }),

  // ------------------------------------------------------------- compression
  inflateOp('gunzip', 'Gunzip', 'gzip', 'Decompress gzip (1f 8b).'),
  inflateOp('zlib-inflate', 'Zlib Inflate', 'zlib', 'Decompress zlib (78 9c…).'),
  inflateOp('raw-inflate', 'Raw Inflate', 'raw', 'Decompress a raw DEFLATE stream.'),
  defineOp({
    id: 'gzip',
    name: 'Gzip',
    category: 'compression',
    description: 'Compress with gzip.',
    params: {},
    run: (input) => gzipSync(input),
  }),
  defineOp({
    id: 'zlib-deflate',
    name: 'Zlib Deflate',
    category: 'compression',
    description: 'Compress with zlib.',
    params: {},
    run: (input) => zlibSync(input),
  }),
  defineOp({
    id: 'raw-deflate',
    name: 'Raw Deflate',
    category: 'compression',
    description: 'Compress as a raw DEFLATE stream.',
    params: {},
    run: (input) => deflateSync(input),
  }),

  // -------------------------------------------------------------------- text
  defineOp({
    id: 'reverse',
    name: 'Reverse',
    category: 'text',
    description: 'Reverse the characters.',
    params: {},
    // Binary data (a file written backwards) is reversed byte by byte.
    run: (input) =>
      isValidUtf8(input)
        ? fromTool(transform, text(input), { op: 'reverse' })
        : input.slice().reverse(),
  }),
  textOp('upper', 'To Upper Case', 'UPPER CASE.', 'upper'),
  textOp('lower', 'To Lower Case', 'lower case.', 'lower'),
  textOp('swap-case', 'Swap Case', 'sWAP cASE.', 'swap-case'),
  textOp(
    'remove-whitespace',
    'Remove Whitespace',
    'Drop spaces, tabs and line breaks.',
    'remove-whitespace',
  ),
  textOp('sort-lines', 'Sort Lines', 'Sort lines alphabetically.', 'sort'),
  textOp('unique-lines', 'Unique Lines', 'Remove duplicate lines.', 'unique'),

  // -------------------------------------------------------------------- data
  defineOp({
    id: 'regex-extract',
    name: 'Regex Extract',
    category: 'data',
    description: 'Every match of a regular expression, one per line.',
    params: {
      pattern: { type: 'text', label: 'Pattern', default: '' },
      flags: { type: 'text', label: 'Flags', default: 'g' },
      group: { type: 'number', label: 'Group (0 = whole match)', default: 0, min: 0, max: 99 },
    },
    run(input, p) {
      if (!p.pattern) throw new ToolError('Regex Extract: the pattern is empty.');
      const flags = p.flags.includes('g') ? p.flags : `${p.flags}g`;
      let re: RegExp;
      try {
        re = new RegExp(p.pattern, flags);
      } catch (e) {
        throw new ToolError(`Regex Extract: ${e instanceof Error ? e.message : String(e)}`);
      }
      const out: string[] = [];
      for (const m of text(input).matchAll(re)) {
        out.push(m[Math.trunc(p.group)] ?? '');
        if (out.length >= 100_000) break;
      }
      return out.join('\n');
    },
  }),
  defineOp({
    id: 'find-flags',
    name: 'Find Flags',
    category: 'data',
    description: 'Every flag{…}-looking token (or your own pattern), one per line.',
    params: { pattern: { type: 'text', label: 'Custom pattern', default: '' } },
    run: (input, p) =>
      findFlags(text(input), buildFlagRegex(p.pattern || undefined), Infinity)
        .map((f) => f.value)
        .join('\n'),
  }),
  defineOp({
    id: 'strings',
    name: 'Strings',
    category: 'data',
    description: 'Printable runs (ASCII and UTF-16), one per line.',
    params: { min: { type: 'number', label: 'Minimum length', default: 4, min: 1, max: 1000 } },
    run: (input, p) =>
      findStrings(input, Math.max(1, Math.trunc(p.min)))
        .map((s) => s.text)
        .join('\n'),
  }),
  defineOp({
    id: 'detect-type',
    name: 'Detect File Type',
    category: 'data',
    description: 'Name the format from its magic bytes.',
    params: {},
    run(input) {
      const found = identify(input);
      if (!found.length) return 'Unknown (no known signature at offset 0)';
      return found.map((s) => `${s.name} (.${s.ext}${s.mime ? `, ${s.mime}` : ''})`).join('\n');
    },
  }),
  defineOp({
    id: 'entropy',
    name: 'Entropy',
    category: 'data',
    description: 'Shannon entropy in bits per byte (8 = random or encrypted).',
    params: {},
    run(input) {
      const counts = new Array<number>(256).fill(0);
      for (const b of input) counts[b]!++;
      return `${shannon(counts, input.length).toFixed(4)} bits/byte`;
    },
  }),
  defineOp({
    id: 'magic',
    name: 'Magic (auto-decode)',
    category: 'data',
    description: 'Try every decoder, keep the most readable result.',
    params: { depth: { type: 'number', label: 'Max depth', default: 5, min: 1, max: 10 } },
    run: (input, p) => autoDecode(input, { maxDepth: p.depth }).best.bytes,
  }),
];
