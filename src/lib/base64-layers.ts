/**
 * Base64 nested in base64: peel every layer and say how many there were. A CTF blob is often
 * base64 twice; a single decode that stops on "U2FsdGVkX1…" text must not be taken for bytes.
 * Used by the OpenSSL blob reader (crypto/_openssl-blob.ts) and the symmetric tool.
 */
import { fromBase64, latin1Decode, utf8Encode } from './bytes';

/** "Salted__" in base64: what a passphrase blob looks like before its last decode. */
export const SALTED_B64 = 'U2FsdGVkX1';
/** The most base64 layers peeled (a blob nested deeper is reported, not peeled further). */
export const MAX_B64_LAYERS = 8;

const B64_TEXT = /^[A-Za-z0-9+/]+={0,2}$/;

/** Text that is base64 and nothing else (white space ignored), at least one full quad long. */
export function isBase64Text(s: string): boolean {
  const clean = s.replace(/\s+/g, '');
  return clean.length >= 8 && clean.length % 4 === 0 && B64_TEXT.test(clean);
}

export interface Base64Peel {
  /** The text of each layer, the input first: layers.length - 1 decodes were done. */
  layers: string[];
  /** The bytes after the last decode (the input as UTF-8 when nothing was base64). */
  bytes: Uint8Array;
  /** The bytes start with Salted__ + salt. */
  salted: boolean;
  /** The last layer still decodes as base64 but the layer limit was reached. */
  limited: boolean;
}

/**
 * Decode base64 as long as the result is itself base64 text. Stops on the first layer that is not
 * (binary, or text that is not base64), so plain text is never decoded by accident.
 */
export function peelBase64(input: string, maxLayers = MAX_B64_LAYERS): Base64Peel {
  const layers = [input];
  let current = input.trim();
  let bytes = utf8Encode(current);
  let decodes = 0;
  while (isBase64Text(current)) {
    if (decodes >= maxLayers) {
      return { layers, bytes, salted: isSalted(bytes), limited: true };
    }
    let next: Uint8Array;
    try {
      next = fromBase64(current.replace(/\s+/g, ''));
    } catch {
      break; // not base64 after all: the current layer is the result
    }
    decodes++;
    bytes = next;
    const text = latin1Decode(next);
    layers.push(text);
    if (!isBase64Text(text)) break;
    current = text.trim();
  }
  return { layers, bytes, salted: isSalted(bytes), limited: false };
}

const SALTED = [0x53, 0x61, 0x6c, 0x74, 0x65, 0x64, 0x5f, 0x5f];

/** Bytes that start with the `Salted__` header and an 8-byte salt. */
export function isSalted(b: Uint8Array): boolean {
  return b.length >= 16 && SALTED.every((c, i) => b[i] === c);
}
