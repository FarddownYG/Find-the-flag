/**
 * Try a short wordlist against a krb5pa hash in the browser. This only catches weak passwords; it
 * verifies each candidate by actually decrypting the pre-auth timestamp (no false positives) and,
 * when it succeeds, checks the recovered timestamp against the packet's own time as extra proof.
 * Anything beyond a short list belongs on a GPU — that command is exported separately.
 */
import { utf8Decode } from '../../lib/bytes';
import type { KrbFinding } from './_krb5';
import { defaultSalt, initPrimitives, parsePaTimestamp, verifyKrb5pa } from './_krb5-crypt';
import { COMMON_PASSWORDS } from './_passwords';

/** Allowed clock skew (seconds) between the decrypted timestamp and the frame time. */
const SKEW = 5 * 60;
/** Hard cap on candidates tried in the tab, so the run always ends. */
export const MAX_CANDIDATES = 20000;

export interface CrackOutcome {
  password: string | null;
  tried: number;
  ms: number;
  /** Decrypted PA-ENC-TIMESTAMP (seconds), when cracked. */
  timestamp: number | null;
  /** Whether that timestamp matches the packet time within the allowed skew. */
  frameMatch: boolean | null;
}

/** Build the candidate list: the supplied wordlist first, then the built-in common passwords. */
export function candidates(finding: KrbFinding, wordlist: Uint8Array | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (w: string) => {
    const t = w.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  };
  if (wordlist) for (const line of utf8Decode(wordlist).split(/\r?\n/)) add(line);
  // The principal name itself is a frequent weak password.
  if (finding.user) {
    add(finding.user);
    add(`${finding.user}1`);
    add(`${finding.user}123`);
  }
  for (const w of COMMON_PASSWORDS) add(w);
  return out.slice(0, MAX_CANDIDATES);
}

/** Run the wordlist against one krb5pa finding. Returns the password and timestamp proof if found. */
export async function crackKrb5pa(
  finding: KrbFinding,
  wordlist: Uint8Array | null,
): Promise<CrackOutcome> {
  const prims = await initPrimitives();
  const salt = defaultSalt(finding.realm, finding.user);
  const list = candidates(finding, wordlist);
  const start = Date.now();
  for (let i = 0; i < list.length; i++) {
    const pw = list[i]!;
    const v = await verifyKrb5pa(prims, finding.etype, pw, salt, finding.cipher);
    if (v.ok) {
      const ts = v.plaintext ? parsePaTimestamp(v.plaintext) : null;
      return {
        password: pw,
        tried: i + 1,
        ms: Date.now() - start,
        timestamp: ts,
        frameMatch: ts === null ? null : Math.abs(ts - finding.time) <= SKEW,
      };
    }
  }
  return {
    password: null,
    tried: list.length,
    ms: Date.now() - start,
    timestamp: null,
    frameMatch: null,
  };
}
