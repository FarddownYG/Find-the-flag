// Deterministic samples for the JavaScript deobfuscator's spied run + CryptoJS decryption.
// Run: node scripts/gen-samples-js-crypto.mjs   (run it again: the bytes are identical)
//
//   js-deobf-cryptojs.html   a made-up CTF page: crypto-js loaded from a CDN (it cannot load in the
//                            sandbox), and an inline script that builds the AES passphrase at run
//                            time from location.hostname + a number + the year in the page title,
//                            then calls Ox5f8(key, blob) -> CryptoJS.AES.decrypt. The blob is the
//                            CryptoJS / `openssl enc -md md5` output, base64-encoded once more.
//
// The ciphertext is made HERE with node:crypto (EVP_BytesToKey MD5 written out, AES-256-CBC), not
// with the app's code: an independent encoder. Fixed salt, so the bytes never change. Fake flag.
import { createCipheriv, createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

export const HOST = 'vault.ctf.example';
export const NUMBER = 0x2a1 * 2 - 5; // 1341, written obfuscated in the script
export const YEAR = '2026';
export const PASSPHRASE = `${HOST}${NUMBER}${YEAR}`;
export const FLAG = 'FTF{spied_key_double_b64}';
const SALT = Buffer.from('5a17c0ffee5a1700', 'hex');

function evpBytesToKey(pass, salt, len) {
  let prev = Buffer.alloc(0);
  const out = [];
  let have = 0;
  while (have < len) {
    prev = createHash('md5')
      .update(Buffer.concat([prev, Buffer.from(pass), salt]))
      .digest();
    out.push(prev);
    have += prev.length;
  }
  return Buffer.concat(out).subarray(0, len);
}

const kiv = evpBytesToKey(PASSPHRASE, SALT, 48);
const c = createCipheriv('aes-256-cbc', kiv.subarray(0, 32), kiv.subarray(32, 48));
const body = Buffer.concat([c.update(FLAG, 'utf8'), c.final()]);
const once = Buffer.concat([Buffer.from('Salted__'), SALT, body]).toString('base64');
const twice = Buffer.from(once).toString('base64');

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Coffre-fort — session ${YEAR}</title>
<script src="https://cdn.example/crypto-js/4.2.0/crypto-js.min.js"></script>
</head>
<body>
<h1>Coffre-fort</h1>
<p id="out">Chargement…</p>
<script>
var _0x3c1a = ['\\x68\\x6f\\x73\\x74\\x6e\\x61\\x6d\\x65', 'match', '${twice}'];
function Ox5f8(_0xk, _0xc) {
  return CryptoJS.AES.decrypt(atob(_0xc), _0xk).toString(CryptoJS.enc.Utf8);
}
(function () {
  var _0xy = document.title[_0x3c1a[1]](/\\d{4}/)[0];
  var _0xn = 0x2a1 * 0x2 - 0x5;
  var _0xk = location[_0x3c1a[0]] + _0xn + _0xy;
  var _0xr = Ox5f8(_0xk, _0x3c1a[2]);
  console.log(_0xr ? 'ok' : 'nope');
})();
</script>
</body>
</html>
`;

writeFileSync(new URL('../public/samples/js-deobf-cryptojs.html', import.meta.url), html);
console.log(`js-deobf-cryptojs.html: ${html.length} bytes, passphrase ${PASSPHRASE}`);
