/**
 * What the watched calls of a sandbox run give away: an OpenSSL / CryptoJS passphrase blob
 * (Salted__, possibly base64 several times) and, among the other arguments of the same call, the
 * passphrase the script built at run time. Each pair is tried outside the sandbox with the
 * symmetric tool's AES and EVP_BytesToKey (crypto/_openssl-blob.ts).
 */
import { decryptSalted, peelBase64, type SaltedResult } from '../crypto/_openssl-blob';
import type { HookCall } from './_js-deobf-hooks';

export interface CryptoFinding {
  /** The call the blob and the key came from. */
  call: HookCall;
  callIndex: number;
  blob: string;
  /** Base64 decodes done before Salted__ appeared. */
  layers: number;
  /** The text of each base64 layer, the blob as passed first. */
  layerTexts: string[];
  passphrase: string;
  result: SaltedResult;
}

export interface CryptoReport {
  found: CryptoFinding[];
  /** Salted__ blobs seen in calls for which no captured argument was the passphrase. */
  unsolved: { call: HookCall; callIndex: number; blob: string; layers: number }[];
}

const MAX_PASS = 512;
const MAX_TRIES = 200;

/** Arguments worth trying as a passphrase: short text, not the blob itself. */
const passCandidates = (args: string[], blobIndex: number): string[] =>
  args.filter(
    (a, i) =>
      i !== blobIndex && a.length > 0 && a.length <= MAX_PASS && !a.startsWith('CipherParams '),
  );

export async function findCrypto(calls: readonly HookCall[]): Promise<CryptoReport> {
  const found: CryptoFinding[] = [];
  const unsolved: CryptoReport['unsolved'] = [];
  const seen = new Set<string>();
  let tries = 0;
  // What other watched functions returned (a key builder that was spied) comes after the arguments.
  const returned = calls
    .map((c) => c.ret)
    .filter((r) => r.length > 0 && r.length <= MAX_PASS && !r.startsWith('hex:'));
  for (let ci = 0; ci < calls.length; ci++) {
    const call = calls[ci]!;
    for (let ai = 0; ai < call.args.length; ai++) {
      const blob = call.args[ai]!;
      if (blob.length < 24) continue;
      const peeled = peelBase64(blob);
      if (!peeled.salted) continue;
      const layers = peeled.layers.length - 1;
      let solved = false;
      for (const pass of [...passCandidates(call.args, ai), ...returned]) {
        const key = `${blob}\u0000${pass}`;
        if (seen.has(key) || tries >= MAX_TRIES) continue;
        seen.add(key);
        // MD5 first (CryptoJS and openssl < 1.1.0), then SHA-256 (openssl 1.1.0+).
        for (const hash of ['md5', 'sha256'] as const) {
          tries++;
          const r = await decryptSalted(peeled.bytes, pass, { hash }, layers);
          if (r && r.padding === 'valid' && r.text !== null) {
            found.push({
              call,
              callIndex: ci,
              blob,
              layers,
              layerTexts: peeled.layers,
              passphrase: pass,
              result: r,
            });
            solved = true;
            break;
          }
        }
        if (solved) break;
      }
      if (!solved && !unsolved.some((u) => u.blob === blob)) {
        unsolved.push({ call, callIndex: ci, blob, layers });
      }
    }
  }
  return { found, unsolved: unsolved.filter((u) => !found.some((f) => f.blob === u.blob)) };
}
