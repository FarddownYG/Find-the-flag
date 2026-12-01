# VERIFICATION.md — Independent verification of Find The Flag

**Verifier:** an independent session that did not write this code. **Stance:** trust nothing (repo
tests, fixtures, RESULTS.md, commit messages, author summaries); a claim is FALSE until an
executable command + its real output proves it. **Precedent that justifies the paranoia:** the
Holloway homoglyph tool once had green tests while being broken live.

**Scope of this run:** the headline user-path auto-detection claims (Tier 1) and all 108 selectable
tools (Tier 2), plus machine gates and repo hygiene. I modified no production code; everything I
wrote lives under `verify/`.

**I don't fix anything — I judge.** Severities: P0 (breaks a headline promise / silent wrong answer
on a mundane input), P1 (a claimed-OK capability fails independently), P2 (partial/overstated/real
defect), P3 (cosmetic/doc).

---

## 0. Method & independent harnesses

Two harnesses load the **real** code via vite SSR (same entry the app worker uses) and install a
`fetch` sentinel (any runtime network call is recorded). Both were proven on hand-made inputs before
any delegation.

- `verify/harness/run-analyze.mjs` — the **user path**: `analyze(bytes,name)` (drop file / paste
  text, NO tool chosen). Prints findings+rank+confidence+checklist+networkCalls+verdict.
- `verify/harness/run-tool.mjs` — drives **any** selectable tool by id through its real `run()`.

Independence rule applied throughout: challenges are built with **external** tools (system
`base64/base32/xxd/tr/zip/openssl/sha256sum`, `python3` PIL/numpy/wave, `ffmpeg`, `convert`) or an
encoder written from the public spec — never by round-tripping a tool against itself, and never
reading the FTF decoder logic to build the encoder (a shared pure *data* protocol table is the only
sanctioned overlap). Each family/tool was re-run by a second (Opus) reviewer who re-executed cited
commands; a claim backed only by a repo fixture where independent reproduction was possible is
downgraded to NON_VERIFIABLE.

---

## 1. Machine gates (run by the verifier, not trusted)

| Gate | Result |
| --- | --- |
| `tsc --noEmit` (typecheck) | **exit 0** |
| `eslint .` (lint) | **exit 0** |
| `prettier --check` | **exit 0** |
| `i18n:check` | **exit 0** (9838 keys × 5 locales; only "identical to English" warnings) |
| `check:privacy` | **exit 0** (875 tracked files clean) |
| `docs:tools` + `git diff` | **exit 0**, "108 tools", no drift |
| `vite build` | **exit 0** |
| `vitest run` (unit) | **exit 0** (all unit tests pass) |
| `playwright test` (e2e, 846 tests) | **green in isolation** — see note |

**e2e note (honest):** my first full run reported `844 passed, 1 flaky, 1 FAILED`
(`exe-analyzer.spec.ts:205` French UI → `net::ERR_HTTP_RESPONSE_CODE_FAILURE`, and `:161` 48 MiB
responsiveness flaky). I ran e2e concurrently with unit tests + the build + 10 vite workflow agents.
Re-running `exe-analyzer` **in isolation** → **11 passed, exit 0** (both tests included). The failure
was self-inflicted CPU/memory contention, not a product defect. The suite is green when run alone.
Caveat for the project: the exe-analyzer 48 MiB tests are resource-sensitive under heavy parallel load.

### Code-smell gate (grep audit) — ALL CLEAN
`:any`/`as any`/`<any>` in src non-test: **0** · `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`: **0**
· `eslint-disable`: **0** · `.skip`/`.only`/`xit`/`fixme`: **0** · real empty `catch{}`: **0** (15
regex hits were `.catch(function(){})` payload *strings* inside js-deobfuscate).

---

## 2. Hygiene & client-side / no-network claim

- **CSP** (`index.html`, meta http-equiv) is real and strict, and matches the README exactly:
  `connect-src 'self' https://api.allorigins.win https://corsproxy.io https://api.codetabs.com`,
  `img-src … https://tile.openstreetmap.org`, `object-src 'none'; base-uri 'none'; form-action 'none'`.
- **Runtime network:** `analyze()` made **zero** network calls on every input tested (sentinel `[]`),
  and a grep of `src/core/` finds **zero** network primitives (fetch/XHR/WebSocket/sendBeacon/import()).
  The only deliberate network paths are the opt-in Web-source URL mode (3 CORS proxies, disclosed) and
  OpenStreetMap map tiles (GPS → Show map) — both CSP-bounded and documented.
- **Privacy gate:** passes; `git log` authors/committers are all no-reply.
- **No Root-Me files / real flags:** corpus fixtures are home-made; `symbol-words.txt` and
  `x86-stego.bin` contain no literal `FTF{` in `strings` (encoded, not plaintext).

### Hygiene findings
| # | Sev | Finding |
| --- | --- | --- |
| H1 | P3 | README internal inconsistency: README:26 "makes no third-party requests" vs the OSM tiles + 3 proxies it then describes; README:44 "The only request … is the opt-in URL mode" ignores OSM tiles. CSP-bounded, not a hole — wording understates. |
| H2 | P3 | Doc drift: `docs/audit-outils.md:3` says "101 outils"; real = **108** (`docs/TOOLS.md` correct). `CLAUDE.md` says "e2e 785" vs **846** now. |
| H3 | P3 | `scripts/check-privacy.mjs` skips `public/samples/` for content rules — a secret/flag planted in a sample would not be caught. Latent gap; not currently exploited. |
| H4 | P2 | `*-bench` e2e specs (`snow-bench`, `variation-selectors-bench`) **exclude** KO fixtures from the test loop via a `KO` Set (not `.skip`, so they don't even show as skipped). Assertions aren't weakened, but the green bar hides that 8 generated fixtures fail. See F-SNOW below. |

---

## 3. Tier 1 — user-path auto-detection (the core risk)

10 families, independent encoders → `analyze()` oracle → Opus re-run review. All reviewers
`rerunConfirmed=true`, `networkCalls=[]` everywhere.

### 3.1 Proven genuine (independent ground truth, through the auto path)

| Family | Verdict | Proof (independent) |
| --- | --- | --- |
| Holloway homoglyph | **OK (capability)** | own encoder (shares only data table); h9 → rank0 **confirmed** `FTF{homoglyph_hexchain_nine}`; flag absent as plaintext (real decode). Strict independent bar 8/9 (h7 truncated, see F-TRUNC). |
| Raw text never normalized | **OK** | h2 (leading U+2000) decodes; same file after NFKC+strip → **0** findings. Decoder receives raw bytes. |
| zero-width / tags / bidi | **OK** | fresh flags → rank0 **confirmed** via auto path; fullwidth (NFKC-sensitive) carrier survives. |
| variation-selectors (canonical) | **OK** | Butler-style `vs6` → rank0 confirmed. |
| Image LSB (plane0 RGB row-major MSB) | **OK** | reviewer's OWN PIL carrier + own flag/seed → rank0 **confirmed**; flag not greppable. |
| Audio WAV LSB (PCM16 bit0 MSB) | **OK** | 3 fresh flags (tone/chirp/noise) via numpy encoder → rank0 **confirmed**; flag not plaintext. |
| Archives (ZIP STORE / polyglot / nested) | **OK** | system `zip` + `cat`; real carve/extract; nested zip→png→tEXt→base64 chain; DEFLATE/nested flag not greppable. |
| PDF after %%EOF (+ b64 attachment) | **OK** | hand-built PDF + PNG with own CRC; zTXt flag not greppable → real decode. |
| Crypto auto-decode (base64/hex/base32/multilayer) | **OK** | external-encoded, ranked **#1**, real decode (flag absent from input). |
| AngeCryption `encrypted` + key | **OK** | independent `openssl` AES-128-CBC decrypt with recovered key → PNG body. Confirms the detection. |
| Large input bounded / no freeze | **OK** | 40 MB → 3.1 s, 65 MB → 3.6 s; heavy passes skipped >32/64 MiB. |
| Capacity-exceeded / truncated — no crash | **OK** | tiny carrier over-capacity → low-confidence candidate, no fabricated flag; truncated files → no exception. |
| 100% client-side at runtime | **OK (P0-clear)** | networkCalls `[]` on every input; `src/core` has no network primitives. |

### 3.2 Defects found independently (NOT in the author's green story, or mislabeled)

| ID | Sev | Defect | Evidence / file:line |
| --- | --- | --- | --- |
| F-FP-HOMO | **P1** | **False positive on benign multilingual text.** A plain note mixing Latin + Cyrillic/Greek/fullwidth letters + em/thin spaces → rank0 `stego-unicode` **"probable"** garbage decode. The "0 false positive" headline is violated for a common input class. | `src/core/_analyze-text.ts:178` — clean-carrier branch `(clean && length>=3 && homoglyphs>=6)` has no readability guard; `clean` (`:177`) only means "no U+FFFD". |
| F-SNOW | **P1** | **SNOW "groups3" emits a CONFIRMED garbage decode at rank0** (`ow{;_ww}`) — a silent wrong answer — while the true secret is never recovered. `bench/RESULTS.md` L76-78 **mislabels** this as a benign "framing divergence, not a regression." It is a confident wrong output. | reran `snow3_groups3_spaces` → rank0 kind=decoded **confirmed** garbage; 6 of 8 SNOW fixtures are this case and are hidden from the green suite (H4). |
| F-RANK | **P2** | **Recovered flag is NOT ranked #1** whenever a carved container precedes it. The project bar is "flag classé n°1"; it fails in archives (rank1/2), pdf (rank1/2), corpus-exotic (apng/forensics/trailing/zip-in-jpeg rank≥2), crypto ROT13 (rank1). | `verdict.rankedFirst=false` reproduced across families; structural `carved`/`container`/`embedded` findings outrank the flag. |
| F-ROT13 | **P2** | ROT13 path: the **undecoded ciphertext** is presented as a `confirmed` flag at rank0 (generic `X{…}` pattern accepted), the real decoded flag sits at rank1. | reran `c04`/`c09`: rank0 = `SGS{nhgbqrp_ebg13_bar}` (raw), flag at rank1. |
| F-TRUNC | **P2** | **Hidden message > 60 chars is truncated** in the finding; a hidden flag/message longer than 60 chars is unreadable to the user. | `src/core/_analyze-text.ts:183` `message.slice(0,60)`; h7 (71-char secret) → `found:false` for the full secret. |
| F-BIGSKIP | **P2** | **Large file with a CLEARTEXT flag reported as "nothing."** A 40 MB file with `FTF{…}` at offset 20 MB → 0 user-visible findings; the skip markers live only in the internal checklist. Violates project rule D3 ("never 'nothing found' without listing the checks"). | reran `big40.bin` (flag confirmed present by grep) → no finding; `big65.bin` → both heavy passes skipped, silent to the user. `src/core/analyze.ts` MAX_SCAN/DETECT thresholds. |
| F-CONTAINER-FP | **P2** | **Clean `.zip` / `.docx` → "confirmed" findings.** An ordinary zip of a text file and a `.docx` surface `confirmed` container-entry findings, so "zero confirmed on clean files" is literally false for very common office/archive files. | `src/core/analyze.ts:56` `childFinding()` maps `node.confirmed → confidence 'confirmed'`. |
| F-NOISE-FP | **P2** | **Random/noise → "probable" hidden data.** Noise PNG → `stego-statistics` "probable" (chi² p=1.000 misread); `/dev/urandom` → "probable AES/VeraCrypt candidate". High-entropy is real, but labeling it "probable hidden data" overstates. | reran `noise8.png`, `r28.bin`, `r30.bin`. |
| F-RECOMP | **P2** | **JPEG recompression of an LSB PNG → silent.** No warning that the lossy step destroyed the LSB layer (doesn't lie — emits nothing — but doesn't warn as the README implies). | reran JPEG q95 of embedded PNG → `findings:[]`, no note; no recompression check in `src/core`. |
| F-MP3 | **P2** | **CLAIM-33 "says plainly MP3/Ogg can't carry sample LSB" not met on the auto path** — MP3 transcode of an embedded WAV → silent (found=false, no loss-of-LSB note). Doesn't fabricate a flag (good). May be met in the manual audio tool UI (not the auto path). | reran `out.mp3` → `format mp3-id3`, findings `[]`, no note. |
| F-TRUNC-WARN | **P3** | Truncated/corrupt file not flagged as truncated (same checklist as a clean file). | reran `trunc-half.png` → format png, 0 findings, no truncation finding. |
| F-VS-DOC | **P3** | `variation-selectors` RESULTS mislabels which 2 cases are the "limits"; canonical recovery works. | author's KO-style inputs didn't match the documented fixtures. |

### 3.3 Independence gaps (detected, but not independently reproduced)

| Claim | Verdict | Why |
| --- | --- | --- |
| Corpus PVD / PIT / LSB-zone fixtures | **NON_VERIFIABLE** | detected on the repo fixture (reproduced), but PVD/PIT are public techniques that **could** have been re-encoded independently and were not — correlated-bug risk not excluded. (zone is plain LSB, trivially reproducible — also not done.) |
| x86-stego / symbol-words corpus | **NON_VERIFIABLE** | FTF-proprietary encodings; detection reproduces and the flag is **not** plaintext (grep=0, genuinely decoded), but no independent encoder exists to exclude correlated bugs. |

---

## 4. Tier 2 — the 108 selectable tools

8 categories, one verify agent (external-oracle known-answers) + one Opus reviewer each; every
reviewer `rerunConfirmed=true`, `independenceOk=true`, and re-ran ≥3 tools itself. **networkCalls `[]`
on every tool run** (except where a tool's job is to fetch — see web-source).

**Totals: 102 OK_PROVEN · 2 KO · 4 NON_VERIFIABLE (108 tools).**

| Category | OK | KO | NON_VERIFIABLE | Oracle used (external) |
| --- | --- | --- | --- | --- |
| encoding-1 (bases/numeric, 13) | 13 | 0 | 0 | Python stdlib + RFC/spec vectors (base58 Bitcoin, base45 RFC 9285, base91 Henke, Z85, bubblebabble) |
| encoding-2 (charcode/text, 12) | 11 | **1** | 0 | python urllib/quopri/binascii/punycode(RFC 3492), ITU Morse, NATO, multitap |
| crypto-classical (17) | 16 | 0 | 1 | published vectors (Vigenère ATTACKATDAWN→LXFOPVEFRNHR, Enigma→BDZGO, Playfair, Bifid FLEEATONCE, Hill) |
| crypto-modern (11) | 11 | 0 | 0 | coreutils/openssl digests + Keccak/BLAKE3/Whirlpool vectors; textbook RSA; AES via openssl; HS256 JWT |
| stego-image-1 (11) | 9 | **1** | 1 | own PIL/numpy LSB encoder, piexif metadata, hand XOR |
| stego-image-2 + text (13) | 12 | 0 | 1 | python `qrcode`, hand PNG-chunk parser, independent R-LSB extract, EAN-13 check digit |
| forensics-1 (10) | 10 | 0 | 0 | `file`, md5/sha, `unzip`, python `sqlite3`, hand-built PDF |
| forensics-2 + audio + misc (21) | 20 | 0 | 1 | `readelf`, python ZipCrypto keys, BF "Hello World", DTMF/Morse synth, unix-ts |

### Tier-2 defects (KO)
| ID | Sev | Tool | Finding |
| --- | --- | --- | --- |
| T2-AUTODECODE | **P2** | `auto-decode` | ROT13 of a bare flag (`SGS{…}`) is missed: the brace-bearing ciphertext scores as flag-shaped (88.7) and no ROT13 candidate outranks it. base64/hex/url/multilayer all work. Same root cause as F-ROT13. |
| T2-STEGANALYSIS | **P2** | `steganalysis` | Flags **clean** synthetic covers as "strong signs of LSB embedding" (false positive on 3 clean covers), and RS analysis **misses** a 100%-capacity embedding (RS≈0). The tool's own verdict is unreliable in both directions. |

### Tier-2 NON_VERIFIABLE (honest — no external oracle exists, tool ran without crashing)
`frequency` (stats, no canonical verdict) · `pit` (PVD/PIT embed is FTF-convention; detection + clean-reject reproduce, but no independent encoder) · `printer-dots` (no real printed scan with known dots; behaves honestly, parity-fail disclosed) · `script-decode` (no reference JScript.Encode `#@~^` decoder available externally).

### Tier-2 lesser notes (within OK_PROVEN)
- **P2 misleading headline**: `text-analyzer` and `image-lab` DO find the hidden flag but their top triage line reads "Nothing stands out" — same honesty cluster as F-RANK. The flag is present, just under a wrong headline.
- P3: `rsa` does not auto-factor a 128-bit modulus in its 2 s budget (honest "attacks tried" table, e=65537 solve works) · `pcap` cosmetic "UDP flows 0" vs 3 DNS flows listed · `zipcrypto-crack` correct but slow (~11 min CPU for 70 known-plaintext bytes). None are crashes or wrong answers.
- A broken author test fixture (`piet_num3.png`, black top-left codel) is correctly diagnosed by the tool — not a tool defect.

---

## 5. Synthesis & score

### 5.1 How much is really proven

- **Selectable tools:** 102/108 proven against an **external** oracle (94%); of the 104 that are
  externally oracleable, 102 pass (**98%**). 2 KO, 4 NON_VERIFIABLE (genuinely no external oracle).
- **User-path detection:** the core capability of every Tier-1 family is **genuinely proven** through
  the real `analyze()` entry with independently-generated challenges (not repo fixtures), flags not
  greppable from plaintext, zero network. The *quality* claims around it (zero false positives, flag
  ranked #1, "nothing found" honesty) are where the real defects live.
- **Client-side / no-network:** strongly proven — `networkCalls []` on every one of hundreds of runs,
  and `src/core` contains no network primitives. The only network is opt-in and CSP-bounded.
- **Machine gates & hygiene:** all green; code-smell audit clean; privacy clean.

### 5.2 Consolidated defects (what a maintainer should fix)

| Sev | ID | One line |
| --- | --- | --- |
| **P1** | F-FP-HOMO | Benign multilingual text → rank0 "probable" garbage homoglyph decode (`_analyze-text.ts:178`). |
| **P1** | F-SNOW | SNOW groups3 → **confirmed** garbage flag at rank0 (silent wrong answer); RESULTS.md mislabels it a benign limit. |
| P2 | F-RANK / T2-* | Flag not ranked #1 behind a carved container (archives/pdf/corpus/ROT13); `text-analyzer`/`image-lab` headline "Nothing stands out" while the flag is found. |
| P2 | F-ROT13 / T2-AUTODECODE | Undecoded ROT13 ciphertext outranks the decoded flag; bare-flag ROT13 missed. |
| P2 | F-BIGSKIP | >32/64 MiB file with a cleartext flag → "nothing found", skip only in internal checklist (breaks D3). |
| P2 | F-CONTAINER-FP | Clean `.zip`/`.docx` → "confirmed" container findings (`analyze.ts:56`). |
| P2 | F-NOISE-FP / T2-STEGANALYSIS | Noise/urandom → "probable" hidden data; `steganalysis` flags clean covers + misses full embedding. |
| P2 | F-TRUNC | Hidden message >60 chars truncated, unreadable (`_analyze-text.ts:183`). |
| P2 | F-RECOMP / F-MP3 | JPEG-recompressed LSB and MP3 transcode → silent (no "lossy destroyed the layer" warning). |
| P3 | H1–H4, F-TRUNC-WARN, F-VS-DOC | README/doc inconsistencies, KO fixtures hidden from the green suite, no truncation warning, variation-selectors doc mislabel. |

### 5.3 False or overstated claims (claim → reality)

1. **RESULTS.md: SNOW KO is "une divergence de cadrage, pas une régression"** → **FALSE.** It emits a
   *confirmed* garbage flag at rank 0 (a confident wrong answer), and 6/8 fixtures are filtered out of
   the green e2e suite so the report looks all-green. [P1]
2. **CLAUDE.md FINI#2 / "0 faux positif"** → **overstated.** True in the P0 sense (no bogus *flag* on a
   mundane photo/PDF/video/prose — I confirmed on 36 independent clean files). FALSE in general: a
   clean `.zip`/`.docx` yields *confirmed* findings, benign multilingual text yields a *probable*
   homoglyph decode, and noise yields *probable* "hidden data". [P1/P2]
3. **"chaque résultat affiche son explication EN HAUT" / flag "classé n°1"** → **FALSE broadly.** The
   flag sits behind carved-container findings in archives, PDF, polyglots and ROT13. [P2]
4. **CLAIM-33 "says plainly MP3/Ogg cannot carry sample LSB"** → **not met on the auto path** (silent). [P2]
5. **detect-bench "15/15, 0 FP"** → holds *against the repo's own corpus/oracle*, but 4 entries
   (pvd, pit, x86-stego, symbol-words) are **NON_VERIFIABLE for independence** — detected on the repo
   fixture only; I could not exclude a correlated encoder/decoder bug. (The flags are genuinely decoded,
   not plaintext-greppable.)
6. **"e2e 785 passed, verts"** → stale count; suite is now **846** and is green **in isolation** (my
   one failure was self-inflicted contention). Claim essentially holds, number is out of date.
7. **docs/audit-outils.md "101 outils"** → **108**. [P3]
8. **README "the page makes no third-party requests"** → understated; OSM tiles + 3 CORS proxies exist
   (opt-in, disclosed, CSP-bounded). [P3]

### 5.4 Final score

| Axis | Verdict |
| --- | --- |
| Machine gates (type/lint/format/i18n/privacy/docs/build/unit) | ✅ PASS |
| e2e (846) | ✅ PASS in isolation (contention caveat) |
| Client-side / no-network / CSP | ✅ PROVEN |
| Repo hygiene (no secrets, no Root-Me, no-reply authors) | ✅ PASS (P3 doc drift) |
| Code-smell gate (any/ts-ignore/eslint-disable/skip/empty-catch) | ✅ 0 |
| Tier 1 — user-path detection capability | ✅ PROVEN (all 10 families) |
| Tier 1 — quality claims (0-FP, #1-rank, honesty) | ⚠️ 2×P1 + several P2 |
| Tier 2 — 108 selectable tools | ✅ 102 OK · 2 KO · 4 NV (98% of oracleable) |

### 5.5 Three-line verdict

1. Find The Flag is **real, not a house of green tests**: its core decoders genuinely recover
   independently-generated flags through the real user path, 102/108 selectable tools match external
   oracles, and it is verifiably client-side with a strict CSP.
2. The lies are in the *quality* framing, not the engine: a **confident wrong SNOW decode mislabeled as
   a benign limit (P1)**, a **false positive on ordinary multilingual text (P1)**, the broken "flag
   ranked #1" promise, and big-file/container/noise cases reported dishonestly (P2).
3. Nothing I tested fabricates a flag on a clean everyday file, makes a hidden network call, or hides a
   failure with `.skip`/`any`/empty-catch — except the 8 KO fixtures *filtered out* of the green bench
   suite, which should be surfaced, not removed.

---

_Artifacts: `verify/harness/` (proven harnesses), `verify/NOTES-systemic.md`, `verify/t1-review-digest.md`,
`verify/t2-review-digest.md`, gate logs `verify/*.log`. Generated challenges + agent scratch under
`verify/t1/`, `verify/t2/` (gitignored). No production file was modified by the verifier._
