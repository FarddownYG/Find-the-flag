import { TLS_LIB_KEY_DER_B64, TLS_LIB_N_DEC } from './_tls-fixtures-extra';

/**
 * Bibliothèque de clés privées de TEST uniquement (jamais de clé réelle). On matche par modulus :
 * si le certificat d'un pcap porte un n connu, on retrouve la clé privée correspondante.
 */
export interface KeyLibEntry {
  label: string;
  note: string;
  der: Uint8Array;
  n: bigint;
  bits: number;
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const KEY_LIBRARY: KeyLibEntry[] = [
  {
    label: 'ftf-test-lib-512',
    note: 'Clé de TEST FTF 512 bits (fixture bibliothèque, publique). Démonstration du matching par modulus.',
    der: b64ToBytes(TLS_LIB_KEY_DER_B64),
    n: BigInt(TLS_LIB_N_DEC),
    bits: 512,
  },
];

/** Entrée de la bibliothèque dont le modulus est strictement égal à n, sinon null. */
export function matchLibrary(n: bigint): KeyLibEntry | null {
  return KEY_LIBRARY.find((entry) => entry.n === n) ?? null;
}
