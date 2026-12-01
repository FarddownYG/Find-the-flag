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

## e2e result (my run, 846 tests) — NOT clean, but contention suspected
- `844 passed, 1 flaky, 1 FAILED` → playwright exit 1.
- FAILED: `e2e/exe-analyzer.spec.ts:205` "French UI, tool text translated" — `page.goto net::ERR_HTTP_RESPONSE_CODE_FAILURE at http://localhost:4173/#/tool/exe-analyzer` on BOTH attempt + retry#1.
- FLAKY: `e2e/exe-analyzer.spec.ts:161` "48 MiB file + 48 MiB appended stays responsive" — toContainText timeout, passed on retry.
- CAVEAT (must resolve before ruling): I ran e2e CONCURRENTLY with unit tests, the gate build, AND the 10-agent Tier-1 workflow (each spinning a vite SSR server). Both failing tests are the heaviest/most timing-sensitive in the suite (48 MiB payloads, preview-server navigation). The HTTP_RESPONSE_CODE_FAILURE + the responsiveness flake both smell like self-inflicted CPU/memory contention, not a product defect.
- TODO (machine quiet, after Tier 1): re-run ONLY these in isolation:
  `CI=true CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test exe-analyzer --trace off`
  - clean pass in isolation => failure was MY contention; suite is green when run alone; note exe-analyzer tests are resource-sensitive. Repo "e2e verts" stands (at 846, not 785).
  - still fails in isolation => genuine P1 (exe-analyzer French route errors) AND repo claim "e2e verts" is FALSE at 846 tests.
- Note: repo/CLAUDE.md claims "e2e 785 passed"; actual suite now declares 846 tests (grew since).

## e2e RESOLVED: the failure was my contention, not a product bug
- Isolated re-run (machine quiet, nothing else): `CI=true npx playwright test exe-analyzer --trace off` -> **11 passed (20.8s), exit 0**, INCLUDING exe-analyzer:161 (48MiB responsive) and exe-analyzer:205 (French UI) that had failed/flaked in the full concurrent run.
- Conclusion: the 1-failed+1-flaky in the full run came from CPU/memory contention (e2e ran concurrently with unit tests + gate build + 10 vite workflow agents). The e2e suite is GREEN in isolation.
- Verdict: repo claim "e2e verts" HOLDS (at 846 tests, not the stale 785). No product defect. Note for the project: exe-analyzer's 48MiB tests are resource-sensitive and can fail under heavy parallel load (a CI-robustness note, not a bug). Log: verify/e2e-exe-isolated.log.

## Tier 1 (user-path) review digest saved: verify/t1-review-digest.md
Headline independent findings (Opus reviewers, all rerunConfirmed=true):
- NEW P1: homoglyph false positive on benign multilingual text — src/core/_analyze-text.ts:178 (clean-carrier branch has no readability guard). "0 false positive" headline violated.
- NEW P1: SNOW groups3 framing emits a CONFIRMED garbage decode at rank0 (silent wrong answer). bench/RESULTS.md L76-78 MISLABELS this as a benign "framing divergence" — it is a confident wrong output, not a benign limit.
- Systemic P2: recovered flag is NOT ranked #1 whenever a carved container precedes it (archives, pdf, corpus-exotic 4/8, crypto ROT13). Project bar "flag classé n°1" fails broadly.
- P2: crypto ROT13 — undecoded ciphertext presented as confirmed flag at rank0, true flag at rank1.
- P2: homoglyph long message truncated at 60 chars (_analyze-text.ts:183) — user cannot read a hidden flag/message >60 chars.
- P2: large file >32/64MiB with a CLEARTEXT flag at offset 20MB reported as "nothing" (skip markers only in internal checklist, not user-visible) — violates D3.
- P2: clean .zip/.docx -> "confirmed" container findings (analyze.ts:56 maps node.confirmed->confirmed); P2 noise PNG -> "probable" stego-statistics; /dev/urandom -> "probable AES/VeraCrypt candidate".
- P2: JPEG recompression of LSB PNG -> silent (no warning it destroyed LSB); P2 MP3/Ogg -> silent in auto path (CLAIM-33 "says plainly" not met on the auto path).
- P3: truncated PNG not flagged as truncated; variation-selectors RESULTS mislabels which 2 cases are the limits.
- GENUINELY PROVEN (independent): Holloway capability (raw NOT normalized — strong proof), zero-width/tags/bidi/canonical-variation-selectors, image LSB 5/5 (reviewer's own carrier), audio WAV LSB (3 fresh flags), archives (STORE/polyglot/nested, real carve), PDF-after-EOF (own CRC PNG, zTXt not greppable), crypto base64/hex/base32/multilayer (ranked #1, real decode), angecryption (openssl AES independent), client-side (networkCalls [] everywhere + grep src/core = 0 network primitives), large-file bounded (40MB 3.1s, 65MB 3.6s), capacity/truncation no-crash.
- Independence gaps: image-lsb PVD/PIT/zone proven on repo fixtures only (reproducible but not reproduced) -> NON_VERIFIABLE; corpus-exotic x86-stego/symbol-words FTF-proprietary -> NON_VERIFIABLE (but grep=0 so genuinely decoded, not plaintext).
