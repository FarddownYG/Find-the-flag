// Deterministic sample for the "WinZip AES cracker" tool.
// Run: node scripts/gen-samples-zip-aes.mjs   (run it again: the bytes are identical)
//
//   winzip-aes.zip   one stored file "flag.txt" encrypted with WinZip AES-256 (AE-2), password
//                    "infected". The archive is built here with node:crypto (PBKDF2-HMAC-SHA1,
//                    AES-256-CTR, HMAC-SHA1) — an independent reference encoder; the tool decodes
//                    it with hash-wasm. Made-up content (FTF{...}), no real challenge file.
import { createHmac, createCipheriv, pbkdf2Sync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const PASSWORD = 'infected';
const PLAINTEXT = Buffer.from('FTF{winzip_aes}'); // 15 bytes — one AES block, so CTR byte order is moot
const FILENAME = Buffer.from('flag.txt');
const STRENGTH = 3; // AES-256
const SALT = Buffer.from('0123456789abcdef', 'ascii'); // 16 bytes for strength 3
const KEY_LEN = 32;

// WinZip key schedule: PBKDF2-HMAC-SHA1(pw, salt, 1000) -> encKey || authKey || verify(2).
const dk = pbkdf2Sync(Buffer.from(PASSWORD), SALT, 1000, 2 * KEY_LEN + 2, 'sha1');
const encKey = dk.subarray(0, KEY_LEN);
const authKey = dk.subarray(KEY_LEN, 2 * KEY_LEN);
const verify = dk.subarray(2 * KEY_LEN);

// AES-CTR with a little-endian counter starting at 1; for a single block the IV is just LE(1).
const iv = Buffer.alloc(16);
iv[0] = 1;
const cipher = createCipheriv('aes-256-ctr', encKey, iv);
const ciphertext = Buffer.concat([cipher.update(PLAINTEXT), cipher.final()]);
const authCode = createHmac('sha1', authKey).update(ciphertext).digest().subarray(0, 10);

const fileData = Buffer.concat([SALT, verify, ciphertext, authCode]);
const crc = 0; // AE-2 stores CRC 0
const usize = PLAINTEXT.length;
const csize = fileData.length;

// 0x9901 AES extra field: version(2) "AE"(2) strength(1) actualMethod(2)
const aesExtra = Buffer.alloc(11);
aesExtra.writeUInt16LE(0x9901, 0);
aesExtra.writeUInt16LE(7, 2);
aesExtra.writeUInt16LE(2, 4); // AE-2
aesExtra[6] = 0x41; // 'A'
aesExtra[7] = 0x45; // 'E'
aesExtra[8] = STRENGTH;
aesExtra.writeUInt16LE(0, 9); // actual method: stored

const METHOD_AES = 99;
const lh = Buffer.alloc(30);
lh.writeUInt32LE(0x04034b50, 0);
lh.writeUInt16LE(51, 4); // version needed (5.1 for AES)
lh.writeUInt16LE(0, 6); // flags
lh.writeUInt16LE(METHOD_AES, 8);
lh.writeUInt16LE(0, 10); // time
lh.writeUInt16LE(0x21, 12); // date (1980-01-01)
lh.writeUInt32LE(crc, 14);
lh.writeUInt32LE(csize, 18);
lh.writeUInt32LE(usize, 22);
lh.writeUInt16LE(FILENAME.length, 26);
lh.writeUInt16LE(aesExtra.length, 28);
const local = Buffer.concat([lh, FILENAME, aesExtra, fileData]);

const cd = Buffer.alloc(46);
cd.writeUInt32LE(0x02014b50, 0);
cd.writeUInt16LE(51, 4); // version made by
cd.writeUInt16LE(51, 6); // version needed
cd.writeUInt16LE(0, 8); // flags
cd.writeUInt16LE(METHOD_AES, 10);
cd.writeUInt16LE(0, 12);
cd.writeUInt16LE(0x21, 14);
cd.writeUInt32LE(crc, 16);
cd.writeUInt32LE(csize, 20);
cd.writeUInt32LE(usize, 24);
cd.writeUInt16LE(FILENAME.length, 28);
cd.writeUInt16LE(aesExtra.length, 30);
cd.writeUInt16LE(0, 32); // comment length
cd.writeUInt16LE(0, 34); // disk
cd.writeUInt16LE(0, 36); // internal attrs
cd.writeUInt32LE(0, 38); // external attrs
cd.writeUInt32LE(0, 42); // local header offset
const central = Buffer.concat([cd, FILENAME, aesExtra]);

const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(1, 8);
eocd.writeUInt16LE(1, 10);
eocd.writeUInt32LE(central.length, 12);
eocd.writeUInt32LE(local.length, 16);
eocd.writeUInt16LE(0, 20);

const zip = Buffer.concat([local, central, eocd]);
const OUT = new URL('../public/samples/', import.meta.url);
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL('winzip-aes.zip', OUT), zip);
console.log(`winzip-aes.zip: ${zip.length} bytes (AES-256, password "${PASSWORD}")`);
