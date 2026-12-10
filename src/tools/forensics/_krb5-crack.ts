/**
 * Try a short wordlist against a krb5pa hash in the browser. This only catches weak passwords; it
 * verifies each candidate by actually decrypting the pre-auth timestamp (no false positives) and,
 * when it succeeds, checks the recovered timestamp against the packet's own time as extra proof.
 * Anything beyond a short list belongs on a GPU — that command is exported separately.
 */
import { pageCaller, reportProgress } from '../../core/page-bridge';
import type { WordlistFile } from '../../core/types';
import { crackWordlist } from '../../core/wordlist';
import type { KrbFinding } from './_krb5';
import { defaultSalt, initPrimitives, parsePaTimestamp, verifyKrb5pa } from './_krb5-crypt';
import { COMMON_PASSWORDS } from './_passwords';

/** Allowed clock skew (seconds) between the decrypted timestamp and the frame time. */
const SKEW = 5 * 60;

export interface CrackOutcome {
  password: string | null;
  tried: number;
  ms: number;
  /** Decrypted PA-ENC-TIMESTAMP (seconds), when cracked. */
  timestamp: number | null;
  /** Whether that timestamp matches the packet time within the allowed skew. */
  frameMatch: boolean | null;
}

/** Built-in candidates tried before the streamed wordlist: the principal name, then common ones. */
function* builtinWords(finding: KrbFinding): Generator<string> {
  if (finding.user) {
    yield finding.user;
    yield `${finding.user}1`;
    yield `${finding.user}123`;
  }
  yield* COMMON_PASSWORDS;
}

/**
 * Run the wordlist against one krb5pa finding, streamed from disk. Returns the password and the
 * timestamp proof if found. Each candidate is verified by actually decrypting the pre-auth
 * timestamp, so there are no false positives.
 */
export async function crackKrb5pa(
  finding: KrbFinding,
  wordlist: WordlistFile | null,
): Promise<CrackOutcome> {
  const prims = await initPrimitives();
  const salt = defaultSalt(finding.realm, finding.user);
  let hit: { pw: string; timestamp: number | null } | null = null;
  const onProgress = pageCaller()
    ? (p: { bytesRead: number; bytesTotal: number; tested: number; elapsed: number }) =>
        reportProgress(p)
    : undefined;
  const res = await crackWordlist(
    wordlist,
    async (pw) => {
      const v = await verifyKrb5pa(prims, finding.etype, pw, salt, finding.cipher);
      if (!v.ok) return false;
      hit = { pw, timestamp: v.plaintext ? parsePaTimestamp(v.plaintext) : null };
      return true;
    },
    { builtins: builtinWords(finding), onProgress },
  );
  if (hit) {
    const { pw, timestamp } = hit as { pw: string; timestamp: number | null };
    return {
      password: pw,
      tried: res.tested,
      ms: res.elapsed,
      timestamp,
      frameMatch: timestamp === null ? null : Math.abs(timestamp - finding.time) <= SKEW,
    };
  }
  return { password: null, tried: res.tested, ms: res.elapsed, timestamp: null, frameMatch: null };
}
