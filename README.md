# Find The Flag

An open-source toolbox for solving CTF challenges, entirely in your browser.

Paste a string or drop a file on the home page and it suggests which tools fit. Each tool
page has **Try** buttons with real examples, so nothing needs a manual. An example is always
labelled **Demo** in the output, and the label goes away the moment you open, drop or paste
your own input (a file you open also puts the example's options back to their defaults). Outputs can be sent to another tool in
one click to chain steps, and anything that looks like a flag (`flag{…}`, `CTF{…}`, or your
event's own format) gets highlighted.

The full list is in [docs/TOOLS.md](docs/TOOLS.md). It covers:

- **Encoding**: Base16/32/45/58/62/64/85/91/100 (Base100 writes bytes as emoji), Base36 / Base26 (numbers, or bytes as one big integer, plus spreadsheet column names), Punycode / IDN (xn-- labels and bare RFC 3492), the NATO phonetic alphabet (both ways, tolerant of case, separators and spelling variants), Braille (Unicode cells to English grade 1 text, 8-dot bytes or dot numbers like 1-25-14, and back), quoted-printable and MIME encoded words (RFC 2045 / 2047: soft line breaks, charsets, whole e-mails with their headers), uuencode / xxencode (begin / end lines with file mode and name, bare lines and uuencode -m; the file comes out as text or a download), Bubble Babble (the OpenSSH fingerprint words, checksum verified), binary, char codes, a Binary / Octal / Decimal / Hex converter (paste text or numbers and it works out the base: a list like `106 124 106` is read as octal, decimal and hex, each reading ranked by the text it gives, with how sure it is; text and numbers, even huge ones, come out in all four bases side by side), URL, HTML entities, Unicode escapes, Morse, phone keypad (multi-tap with or without separators, T9, encoding, vanity numbers like 1-800-FLOWERS), and a CyberChef-style auto-decoder.
- **Crypto**: ROT/Caesar, XOR (brute force, repeating-key crack, known plaintext), Vigenère (with cracking), Atbash, affine, Bacon, rail fence, columnar transposition (double, Myszkowski, route / spiral, scytale, and a solver that finds the key from the ciphertext), Playfair / two-square / four-square (with the squares and the working pair by pair, and a key search that recovers a Playfair key from English or French ciphertext by simulated annealing), Bifid / Trifid (keyed square or cube, any period, the coordinates rows shown block by block, and a period finder when the key is known), Hill cipher (n × n key as numbers or a keyword, mod 26 / 29 / 37, the inverse matrix and why a key has none, the key recovered from known plaintext, and a 2×2 crack with no key), Polybius / tap code, ADFGX / ADFGVX (keyed 5×5 or 6×6 square, your own coordinate letters, columnar transposition key), Nihilist cipher (Polybius numbers plus a repeating key, with a key-length helper that reads the number stream, and the Nihilist transposition), substitution solver, a cipher identifier (paste an unknown ciphertext: index of coincidence, chi-squared, periodic IoC, Kasiski, doubled letters, digraph repeats, the 25-letter / J-missing and ADFGVX-letters checks and more rank the likely families, each with the reasons that fired and a one-click Open in the right tool; encodings it recognises through the other tools' detectors come first), symbol ciphers (picture alphabets: click the Pigpen / Freemason, flag semaphore or Braille symbols you see on an on-screen keyboard to get the letters, or type letters to draw them as an SVG / PNG; printable reference sheets), frequency analysis, Enigma machine (Enigma I, M3 and M4 with real rotors, rings and plugboard, a step table that follows every key press and the double step, crib positions and a crib search for the rotor order and start positions), hash identification and computation, JWT, symmetric ciphers (AES in ECB / CBC / CTR / CFB / OFB / GCM, DES / 3DES, RC4, ChaCha20 and ChaCha20-Poly1305; reads `openssl enc` files with their `Salted__` header, EVP_BytesToKey or `-pbkdf2` key derivation, checks the padding or tag to tell a right key from a wrong one, and can try every mode on your key), and a hash length-extension attack (from a known MD5 / SHA-1 / SHA-256 / SHA-512 of `secret ‖ message` and the length of the secret, forge a valid hash of `secret ‖ message ‖ glue padding ‖ your own data` without the secret — the classic hashpump / hash_extender attack on secret-prefix MACs; it reimplements the four Merkle–Damgård hashes with a settable state so hashing resumes from the known digest, tries a range of secret lengths at once, gives the forged message URL-encoded and as raw bytes, and names the constructions it cannot touch — HMAC, SHA-3, BLAKE; everything in the browser, nothing sent).
- **Steganography**: LSB extraction (zsteg-style auto scan), EMD (Exploiting Modification Direction: groups of n pixels carry one base-(2n+1) digit; decodes with your n, k, weights, digit order, scan, offset and channel and shows the text, the printable and readable rates and the raw digit stream, searches the usual settings ranked by readability with a one-click "use these settings", or hides a message in a cover image with a round-trip check; lossless PNG only), hidden bits in base64 / base32 padding (the unused bits of the last symbol of each padded line, read MSB first into bytes with the count of lines per padding type and the ordinary decoding next to them; follows up to 8 layers by itself when the hidden payload is again base64 / base32 lines, or hides a message that way with a round-trip check), bit planes and colour filters (stegsolve-style), PNG/JPEG/GIF structure (with IHDR CRC repair), a PNG chunk surgeon for black or broken PNGs (lists every chunk where pngcheck stops at the first error, shows the text chunks, puts shuffled IDAT chunks back in order from a text-chunk hint, by hand or by search, repairs CRCs, signature, zlib header and IHDR size, and shows the rebuilt image), EXIF/metadata, an aperisolve-style image analyzer (every EXIF/IPTC/XMP/ICC field, GPS on a map, MD5/SHA hashes and file comparison, EXIF thumbnail checked against the picture, appended data, strings), QR codes, a barcode reader (every 1D and 2D code of a picture, read by the zxing-cpp engine loaded on demand: Code 128 / 39 / 93, Codabar, ITF, EAN / UPC, DataBar, Data Matrix, Aztec, PDF417, MaxiCode, QR and Micro QR, with text, raw bytes, error correction, orientation and position, numbered boxes drawn on the picture, and helper passes for hard pictures: inverted, tilted, speckled, too small or without a quiet zone, each saying which one worked), the same decoder for a barcode written out as text (1 and 0 or ▮ and ▯ bars, bar widths, or a grid of modules), printer tracking dots (the Xerox DocuColor "yellow dots" found in a scan and decoded to print date, time and printer serial with a parity check, or a pasted / built 15 × 8 dot matrix), a colour-channel reveal (R/G/B/C/M/Y/K, colour ink only, contrast stretch), zero-width Unicode text, hidden Unicode text (lookalike letters found from the Unicode 16.0.0 confusables data, with every unusual code point named and shown with its category and block; invisible characters read in every scheme: zero-width binary with any pair of ZWSP / ZWNJ / ZWJ / BOM / word joiner, tag characters, variation selectors; the pattern of swapped letters read as a hidden channel; and an encoder for each, with a round-trip check), whitespace, and a full-scan text analyzer that runs every hidden-text check on a pasted text at once (acrostics of lines, words, sentences and paragraphs, regular picks, line orders and columns, invisible characters, trailing whitespace, homoglyphs and letter case as bits, encodings including leet, Morse and phone multi-tap, text typed with the wrong keyboard layout, classical ciphers with French and English key recovery) and ranks the results by French / English readability and by how unlikely each find is by chance.
- **Forensics**: hexdump / `xxd -r`, file type from magic bytes, `strings`, carving of embedded files (binwalk-style), archive extraction (including ZipCrypto with a known password), a PDF analyzer (pdfid / pdf-parser / peepdf style: every object and stream, xref tables and streams, object streams unpacked, incremental updates as revisions with the text each one showed, hidden / invisible text, JavaScript and embedded files extracted, forms, Info and XMP metadata, RC4 / AES decryption with the empty or a typed user password; damaged xref rebuilt by scanning), entropy, an executable analyzer (ELF, PE and Mach-O read like `readelf` / PE-bear without running anything: headers, sections with entropy, symbols with C++ demangling, imports, resources, checksec-style protections, packer hints, strings per section), and a binary analyzer for big unknown files and disk images (a BIN without its CUE: sector layout, data and audio tracks, rebuilt `.cue`, cooked `.iso`, ISO 9660 / Joliet / Rock Ridge files; FAT12/16/32 with deleted files; raw data as numbers, ENVI rasters), read in chunks so multi-gigabyte images never sit in memory (copies out of raw CD sectors stay under 64 MiB unless asked), a SQLite database explorer (browser history, app data, CTF `.db` files: header, freelist and journal mode, tables / views / indexes / triggers with their CREATE statements and row counts, a paginated table viewer with BLOBs shown as size, hex preview and file type and offered for download, a SQL box that only accepts read-only statements and says why it refuses the others, rows that were deleted but are still in the file found in freeblocks, unallocated space and freelist pages, `-wal` files read and applied to a copy to show the newer state, Chrome and Firefox history with WebKit / PRTime microseconds turned into UTC, and a search of every text cell for flags; the SQL engine, sql.js, is bundled and works on an in-memory copy), and a JavaScript deobfuscator (a static peel that reads an obfuscated script and never runs it: string escapes, `"a" + "b"`, `unescape`, `decodeURIComponent`, `String.fromCharCode`, `atob` and `eval("…")` / `Function("…")()` opened round after round, then re-indented; and a sandbox that runs the script once in a throwaway worker of its own, with the network cut off, and records every `eval`, `Function` (also reached as `(0)["constructor"]["constructor"]`), `setTimeout("code")`, `unescape`, `atob`, `decodeURIComponent` and `document.write` as a layer, lists each blocked `fetch`, `XMLHttpRequest`, `WebSocket` or `import()` without making the request, and is stopped by force at a time limit; the limits of that design are written on the page), and a Microsoft Script Encoder decoder (turns the `#@~^…^#~@` blocks of JScript.Encode / VBScript.Encode — screnc output still found in old pages, HTAs and malware — back into the script they hide, verifies the trailing checksum, decodes partial / truncated blocks best-effort, finds every block in a whole page, and hands the result to the JavaScript deobfuscator; everything in the browser).
  and a web source analyzer (a page's HTML, a JavaScript file or a source map read the way DevTools shows them: a page's scripts, links, forms, hidden fields and comments; the source map found from `//# sourceMappingURL=`, an inline `data:` URI, a `.map` pasted under the script or chosen as a file, or, in URL mode, the usual `<script>.map` address; every original file of `sourcesContent` as a tree, opened as text, downloaded or zipped, including components no page imports; and a secret hunter over all of it: password-like assignments and comparisons, JWTs decoded, AWS / GitHub / Google / Stripe / Slack key formats, PEM private keys, high-entropy strings, base64 / hex blobs with a preview and flags, each with its file and line. Pasting is the main way in; an opt-in URL mode reads the one address you type through public CORS proxies and says so plainly), and an XSS workshop for authorised CTF / pentest work (paste the response source with a marker and it classifies where the input is reflected — HTML text, a quoted or unquoted attribute, a URL or event-handler attribute, a `<script>` string or code, a comment, CSS — and whether `< > " '` came back raw or escaped; a payload generator tailored to each context, every payload saying which filter it defeats: no-`<script>` `<img>` / `<svg>` vectors, event-handler breakouts that need no angle brackets, case variation, `${…}` template injection, comment and tag closing; a cookie-exfil builder that drops your own collector URL into ready `new Image()`, `<img onerror>`, `fetch` and `sendBeacon` payloads; and a sandbox tester that runs a payload in an isolated iframe — a null origin and the frame's own strict CSP — so you watch it fire while it reads no real cookie and reaches no network, every blocked exfil attempt listed and never sent; a help panel walks through getting a free collector, webhook.site step by step. It sends, fetches and hosts nothing itself; authorised targets only), and a PHP vulnerability auditor (paste PHP source — your own, or one you dumped over an LFI with `php://filter` and decoded — and it tracks attacker input from source to sink: where `$_GET` / `$_POST` / `$_COOKIE` / `$_FILES` / `$_SERVER` / `php://input` enters, where it lands (include / require, `system` and the shell family, `eval` / `assert` / `preg_replace /e` / `extract`, `unserialize`, SQL built by concatenation, `move_uploaded_file`, `curl`, `header`, `echo`) and what control sits between — a whitelist, a cast, `basename`, a prepared statement, an escape — so a guarded sink is refuted as safe and only an exploitable path is reported; plus type juggling and magic hashes (`==` on a `0e` digest, `strcmp` / `in_array` without strict), weak randomness, broken password hashing, and dangerous `php.ini` directives; each finding naming the source→sink path, the payload _family_ (educational) and the fix, with a confidence. It is 100% static: it reads only what you paste, runs and contacts nothing; the version-banner check reports the PHP2Shell CVEs as detection and patch advice only, never a proof of concept).
- **Audio**: spectrogram (the file's real sample rate is read from the MP3 / FLAC / Ogg / Opus / AAC / MP4 header before decoding, so nothing is resampled; the default view is the whole 0 Hz to Nyquist band, with FFT size, frequency and time zoom, log or linear axis, colour maps and labelled axes), DTMF tones, Morse from audio, SSTV (slow-scan television pictures decoded from a recording: Robot 36 / 72, Martin M1 / M2, Scottie S1 / S2 / DX and PD 50 to 290, found from the VIS header or from the rhythm of the sync pulses when the header is lost, with slant correction, a manual line time, partial pictures and the weak spots reported), and an audio lab that makes a voice listenable again: reverse, speed up / slow down with the pitch (band-limited resampling), time-stretch and pitch-shift separately (WSOLA), left / right / mid / side channels with an exact mono check, chained in any order ("reverse, speed 1/1.5" undoes a reversed voice sped up ×1.5), with a player, a WAV download and the spectrogram of the result. It does no speech recognition: you do the listening. Audio steganography reads the low bits of WAV / AIFF samples straight from the file (8 / 16 / 24 / 32-bit integer and float, any channel count; an auto scan of the usual layouts ranked by readability and file signatures that also reads a 32-bit length header, or manual bit planes, channels, bit order, sample step and start sample), lists the chunks of WAV / AIFF files, ID3 tags (cover pictures extracted), MP3 frames (data between or after them, the Xing / LAME header), FLAC metadata blocks and Ogg comments, finds data glued after the audio, and plots where the low bit planes carry data. It says plainly that MP3 / Ogg cannot carry sample LSB data and that DeepSound, SilentEye and Steghide use formats it does not decode.
- **Misc**: number bases and `long_to_bytes`, timestamps, text transforms.
- **Recipe workshop** (`#/recipe`): chain operations on an input, CyberChef-style. Three columns (searchable operations, the recipe with inline parameters, input and output), a live bake in a worker after each change, every step's output inspectable as text or hex, steps that can be disabled, duplicated, dragged or moved with Alt+↑/↓, and an error that stays on its step without touching the recipe. The 55 built-in operations are adapters over the tools' own functions (Base64 to Base91, hex, URL, entities, XOR, ROT, Vigenère, AES / DES / ChaCha, CryptoJS / OpenSSL passphrases, hashes, gzip / zlib / raw deflate, regex, flags, strings, file type, entropy, auto-decode). You can write your own operation in JavaScript: it runs in the JavaScript deobfuscator's sandbox (a throwaway worker with every way out stubbed, stopped after 3 s). A recipe lives in the URL (share the address) or a JSON file; custom code in a shared recipe stays off until you have read and approved it.
- **Resources**: a directory of 63 external CTF tools, cheatsheets and training sites — links only, nothing runs here — filterable by category and type with a text search. Initial list from [gregalletti/CTF_tools](https://github.com/gregalletti/CTF_tools).

## Principles

- **Everything runs client-side.** No backend, no account, no database. Files you open never
  leave the tab. Fonts and libraries are bundled; the page makes no third-party requests and
  ships a strict Content-Security-Policy. The two opt-in exceptions: when a photo has a GPS
  position, clicking **Show map** loads OpenStreetMap tiles of that area (coordinates and
  map links are shown without it); and in the Web source analyzer, setting **Input** to URL
  and pressing **Run** asks one public CORS proxy at a time (allorigins.win, corsproxy.io,
  codetabs.com: the only three origins the policy allows, `connect-src`) for the one address
  you typed and the source map that script names. Nothing is requested on load, in Auto or
  Paste mode, or by anything else; the proxy operator sees the URL and the page, which the
  tool says next to the option.
- **No telemetry, no tracking, no cookies.** The only thing stored is your optional custom
  flag pattern, in your own browser's `localStorage`.
- **Analysis only, with one payload workbench.** The tools decode, decrypt, identify and extract
  data that _you_ provide. There are no scanners and nothing that sends traffic to a third-party
  system. The one tool that deals in exploitation, the XSS workshop, is a workbench, not a weapon:
  it classifies a reflection, writes payloads and runs them in an isolated in-browser sandbox, but
  like everything else it sends, fetches and hosts nothing itself — it has no collector and runs no
  victim bot, and its sandbox executes payloads only in a null-origin iframe that reaches no
  network. You aim the payloads it writes at your own authorised targets (a CTF, your own app); the
  tool never touches them. The only request that targets another site is the opt-in URL mode above: the
  address you typed and the source map that script names (or, when it names none, the `.map`
  that conventionally sits next to it), each read once per run through a public proxy, like
  opening them in a browser; never a crawl, a scan or a list of paths (other paths worth a
  look are only suggested as text), and private and local addresses are refused. Keep
  contributions within that scope: it is what makes the site legal to host publicly.

## Languages

The interface is available in English, French, Russian, Simplified Chinese and Hindi. The
language follows your browser, and the picker at the top of the sidebar overrides it (the
choice is kept in `localStorage`). Translations are static files in `src/i18n/locales/`;
nothing is translated at run time. Technical terms and tool names (base64, XOR, EXIF,
Whitespace, hash, flag, GPS…) stay as they are in every language.

| Language       | Status                                                       |
| -------------- | ------------------------------------------------------------ |
| English (`en`) | source                                                       |
| French (`fr`)  | complete                                                     |
| Russian (`ru`) | complete, **native review to do** (relecture native à faire) |
| Chinese (`zh`) | complete, **native review to do** (relecture native à faire) |
| Hindi (`hi`)   | complete, **native review to do** (relecture native à faire) |

The Russian, Chinese and Hindi files were written without a native speaker; corrections
are welcome, and [docs/TRANSLATION_REVIEW.md](docs/TRANSLATION_REVIEW.md) lists what to check
first. `npm run i18n:check` fails on a key missing from one language, a stale key, a
missing plural form, a placeholder mismatch or a translated technical term.

## Run it

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ — host it anywhere (relative paths)
```

The build is plain static files: GitHub Pages, any web server, or `npx vite preview`.
The live site is deployed by Vercel from `main`; the CI workflow (`.github/workflows/ci.yml`)
runs every check on each push and pull request.

## Add a tool

One file in `src/tools/<category>/`, nothing else to register. See
[docs/ADDING_A_TOOL.md](docs/ADDING_A_TOOL.md). A minimal tool is about 20 lines.

## Checks

```sh
npm run check      # types, lint, format, unit tests (every tool example runs), i18n, privacy
npm run test:e2e   # every tool example, clicked through the real UI in Chromium
npm run docs:tools # regenerate docs/TOOLS.md after adding a tool
```

`npm run test:e2e` uses Playwright's Chromium (`npx playwright install chromium`), or set
`CHROMIUM_PATH` to an existing Chromium binary.

`npm run check:privacy` fails on personal data in tracked files or in commit metadata
(e-mail addresses, home paths, keys, tokens). Commit with a no-reply address, for example
`git config user.email "<id>+<username>@users.noreply.github.com"`.

## Architecture

```
src/core/      tool contract (types.ts), registry (auto-discovery), worker runner,
               exact PNG/BMP/WAV decoders, flag spotting
src/lib/       shared helpers: bytes/hex/base64, English scoring, French + English
               readability (word lists, word classes, set phrases), magic-byte database
src/tools/     one file per tool, grouped by category
src/recipe/    recipe workshop: operation registry (adapters over src/tools), bake engine,
               its worker, custom operations, URL / JSON sharing
src/ui/        the shell: sidebar, triage, tool page, output renderers, styles
e2e/           Playwright suite generated from the tool examples
scripts/       sample generators and maintenance scripts
public/samples small generated files used by the examples
```

Tools are pure functions `(input, options) → output blocks`. The shell builds the form from
the tool's declaration, runs it in a Web Worker (typing cancels the previous run), and
renders the blocks. Big inputs never block the page: audio is decoded in the worker and kept
there between runs, files read on demand reach it as a handle only. Tools never touch the DOM, so they also run in Node for the tests.

## Licence

Copyright (C) 2026 Find The Flag contributors. [GNU GPL v3](LICENSE) or later (`GPL-3.0-or-later`): you may use, study, change and share
the code; versions you distribute must stay under the same licence, with their source.
Third-party packages keep their own licences: `fflate`, `fast-png`, `exifr`,
`hash-wasm` (MIT), `sql.js` (MIT; SQLite compiled to WebAssembly, SQLite itself is in the public domain), `jsqr` (Apache-2.0), `zxing-wasm` (MIT; it bundles zxing-cpp, Apache-2.0, compiled to WebAssembly), `jpeg-js` (BSD-3-Clause), Leaflet (BSD-2-Clause),
Martian Mono, Noto Sans SC and Noto Sans Devanagari (SIL Open Font License 1.1). Map tiles © OpenStreetMap contributors.
The Unicode 16.0.0 data of the hidden-Unicode tool (names, categories, blocks, confusables) is under the Unicode License v3: see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
