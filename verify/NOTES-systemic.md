# Systemic verification notes (verifier, independent)

Durable scratch of facts I established directly (not via subagents). Folded into VERIFICATION.md later.

## Harnesses I built & PROVED (independent of FTF decoders)
- `verify/harness/run-analyze.mjs` — loads the REAL user-path `analyze()` via vite SSR, feeds bytes we control, prints findings+checklist+verdict, installs a fetch sentinel. PROVED: system-`base64`-encoded `FTF{verif_b64_indep_9z}` → rank 0, confirmed, pass; networkCalls [].
- `verify/harness/run-tool.mjs` — drives any of the 108 selectable tools by id via real `run()`. PROVED: base64 decode of system-encoded flag → exact; caesar brute on `tr`-generated ROT13 → `FTF{caesar_indep}` ranked/highlighted.

## Machine gates (I ran them, not trusted)
- typecheck exit 0; lint exit 0; format:check exit 0; i18n:check exit 0 (9838 keys×5 locales, only "identical to English" warnings); check:privacy exit 0 (875 tracked files clean); docs:tools = "108 tools"; docs git-diff exit 0 (no drift); build exit 0; vitest unit exit 0. e2e: running (846 tests declared).
- Logs: verify/gates.log, verify/unit.log, verify/e2e.log.

## Code-smell gate audit (grep) — ALL CLEAN
- `:any`/`as any`/`<any>` in src non-test: 0 (5 hits were comments).
- `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`: 0.
- `eslint-disable`: 0.
- `.skip`/`.only`/`xit`/`xdescribe`/`fixme`: 0.
- empty catch blocks: 0 real (15 regex hits were `.catch(function(){})` payload STRINGS inside js-deobfuscate).

## Client-side / network claim (README CLAIM-2/4/13 etc.)
- src/ fetch usages: sample loading (`tool-view.ts` fetch `samples/...` = same-origin), and the Web source analyzer `_web-source-fetch.ts` which DOES `globalThis.fetch` remote URLs via 3 CORS proxies — this is DISCLOSED (README:29-31) and opt-in (URL mode).
- CSP present & strict in `index.html` (meta http-equiv), matches claims exactly:
  `connect-src 'self' https://api.allorigins.win https://corsproxy.io https://api.codetabs.com; img-src ... https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; form-action 'none'`.
- Runtime: analyze() made ZERO network calls on every input tested (sentinel []). Robustness agent to confirm across all inputs.
- MINOR INCONSISTENCY (P3): README:26 "the page makes no third-party requests" then README:44 "The only request that targets another site is the opt-in URL mode" — but OSM map tiles (README:27-28, img-src) are ALSO a third-party request. Wording understates it. Not a security hole (CSP-bounded, opt-in).

## KO handling in bench e2e specs (honesty of the "green suite")
- `e2e/snow-bench.spec.ts` and `e2e/variation-selectors-bench.spec.ts` EXCLUDE the KO fixtures from the test loop via a `KO` Set filter (NOT `.skip`, so they don't even show as skipped in the report).
- Assertions on remaining (green) fixtures are unchanged (`toContainText(secret)`), so no assertion is *weakened* — but the suite reads all-green while 8 generated fixtures (SNOW groups3 ×6, variation 06-low-bytes + 08-short) are silently removed. A reader of the report cannot tell 8 cases fail.
- SNOW effectively handles only 2/8 (one framing convention). RESULTS.md documents this openly. Classify: honest-but-the-green-suite-hides-it → downgrade SNOW tool completeness. P2 (overstated/partial), pending `invisible` agent's independent check of whether KO cases are genuine limits or broader breakage.

## Exotic corpus fixtures are NOT plaintext (genuine-decode check)
- `public/samples/symbol-words.txt`: lorem-like words ("habitant elit gravida…"), NO literal `FTF{` in strings → flag encoded nibble-per-word; recovery would be a real decode.
- `public/samples/x86-stego.bin`: NO literal `FTF{` in strings → encoded in instruction encoding; recovery would be a real decode.
- (corpus-exotic agent to confirm detection + independence.)

## Doc drift (P3)
- `docs/audit-outils.md:3` "101 outils" — STALE; real = 108 (docs/TOOLS.md:5 "108 tools" is correct, matches `docs:tools`).
- `CLAUDE.md` "e2e 785 passed" vs 846 e2e tests now declared — internal state file, not shipped.

## check-privacy gap (P3)
- `scripts/check-privacy.mjs` SKIPS `public/samples/` for the content rules (email/home-path/key/token). A secret or real flag placed in a sample file would NOT be caught by the privacy gate. Samples are supposed to be home-made; the gap is latent, not currently exploited (privacy gate passed, but it never looked at samples' contents).
