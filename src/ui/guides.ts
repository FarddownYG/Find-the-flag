/**
 * "Which one do I pick?" When a search is about a task several tools share (a ZIP, a hash, a
 * capture…), the sidebar shows one short line per tool saying when to use it, best first.
 * A guide comes up when the query contains one of its `on` words (normalized: lowercase, no
 * accents). Texts are translated under ui.guide.<id>.title and ui.guide.<id>.<tool id>.
 */
import { tOr } from '../i18n';
import { normalize, queryWords } from './search';
import { placeOf } from './taxonomy';

export interface Guide {
  id: string;
  title: string;
  on: string[];
  /** Tool id → when to pick it (English fallback), in the order to try them. */
  pick: [tool: string, when: string][];
}

export const GUIDES: Guide[] = [
  {
    id: 'zip',
    title: 'A ZIP file: which tool?',
    on: ['zip', 'zipcrypto', 'winzip'],
    pick: [
      ['extract', 'Just open it, layers and nested files included.'],
      ['archive', 'List the entries, or decrypt with a password you already have.'],
      [
        'zipcrypto-crack',
        'Encrypted with ZipCrypto and you know part of a file inside (a PNG header, a known file).',
      ],
      ['zip-aes-crack', 'Encrypted with AES (WinZip): export the hash, try weak passwords.'],
    ],
  },
  {
    id: 'hash',
    title: 'A hash: which tool?',
    on: ['hash', 'hashes', 'md5', 'sha1', 'sha256', 'sha512', 'bcrypt', 'empreinte', 'hachage'],
    pick: [
      ['hash-crack', 'A raw MD5/SHA1/SHA256/SHA512/NTLM hash to crack with a wordlist.'],
      ['hash-identify', 'You do not know which hash it is: start here.'],
      ['hash', 'Compute hashes of a text or file to compare.'],
      ['shadow-crack', 'Lines from a Linux /etc/shadow file.'],
      ['ntlm-crack', 'Windows SAM / pwdump lines or an NT hash.'],
      ['hash-extender', 'A signature H(secret + message) you must extend.'],
    ],
  },
  {
    id: 'password',
    title: 'A password to recover: what protects it?',
    on: ['password', 'mot de passe', 'mdp', 'craquer', 'cracker', 'crack', 'casser', 'bruteforce'],
    pick: [
      ['hash-crack', 'A raw hash (MD5, SHA-1/256/512, NTLM) and a wordlist.'],
      ['zipcrypto-crack', 'A ZipCrypto ZIP with a file you partly know.'],
      ['zip-aes-crack', 'An AES (WinZip) ZIP.'],
      ['pdf-crack', 'A protected PDF.'],
      ['shadow-crack', 'A Linux /etc/shadow file.'],
      ['ntlm-crack', 'A Windows SAM dump or NT hash.'],
      ['wpa-handshake', 'A Wi-Fi capture.'],
      ['ntlm-hashes', 'Windows logins (SMB, HTTP) in a capture.'],
      ['kerberos-extract', 'Kerberos in a capture.'],
      ['jwt', 'A JSON Web Token signed with a secret.'],
    ],
  },
  {
    id: 'unknown',
    title: 'Something unknown: where to start?',
    on: ['inconnu', 'unknown', 'identifier', 'identify', 'quoi', 'what', 'detect', 'detecter'],
    pick: [
      ['auto-decode', 'Text that looks encoded (Base64, hex, URL…).'],
      ['cipher-identify', 'Letters that look encrypted.'],
      ['hash-identify', 'A fixed-length string of hex or a $…$ hash.'],
      ['file-type', 'A file whose type you do not know.'],
      ['binary-analyzer', 'A large binary or disk image.'],
    ],
  },
  {
    id: 'decode',
    title: 'Something to decode: which tool?',
    on: ['decode', 'decoder', 'decodage', 'encodage', 'encoding'],
    pick: [
      ['auto-decode', 'You do not know the encoding: it tries the chains for you.'],
      ['base-convert', 'Numbers in binary, octal, decimal or hex.'],
      ['cipher-identify', 'It looks like a cipher rather than an encoding.'],
    ],
  },
  {
    id: 'image',
    title: 'Something hidden in an image: where to start?',
    on: ['image', 'photo', 'picture', 'png', 'jpg', 'jpeg', 'stego', 'steganographie'],
    pick: [
      ['image-lab', 'Start here: every view and check at once.'],
      ['lsb', 'Data in the lowest bits of the pixels.'],
      ['metadata', 'EXIF, GPS and comments.'],
      ['png-surgeon', 'A PNG that will not open or looks black.'],
      ['qr', 'A QR code, even damaged.'],
    ],
  },
  {
    id: 'text',
    title: 'Something hidden in a text: where to start?',
    on: ['invisible', 'texte cache', 'hidden text', 'acrostiche', 'acrostic'],
    pick: [
      ['text-analyzer', 'Start here: every check at once.'],
      ['zero-width', 'Invisible zero-width characters.'],
      ['whitespace', 'Spaces and tabs at the end of lines.'],
      ['unicode-hidden', 'Lookalike letters or odd code points.'],
    ],
  },
  {
    id: 'capture',
    title: 'A network capture: which tool?',
    on: ['pcap', 'pcapng', 'capture', 'wireshark', 'reseau', 'network'],
    pick: [
      ['pcap', 'Start here: streams, files, credentials.'],
      ['tls-decrypt', 'The traffic is encrypted (HTTPS / TLS).'],
      ['usb-hid', 'USB traffic: what the keyboard typed.'],
      ['wpa-handshake', 'Wi-Fi traffic.'],
      ['covert-channels', 'The data hides in the packet headers.'],
    ],
  },
  {
    id: 'audio',
    title: 'A sound file: which tool?',
    on: ['audio', 'son', 'sound', 'wav', 'mp3', 'enregistrement', 'recording'],
    pick: [
      ['spectrogram', 'Start here: text or pictures drawn in the sound.'],
      ['audio-stego', 'Data in the samples or the file structure.'],
      ['morse-audio', 'Beeps.'],
      ['dtmf', 'Phone keypad tones.'],
      ['sstv', 'A screeching radio picture (SSTV).'],
    ],
  },
  {
    id: 'rsa',
    title: 'RSA: which tool?',
    on: ['rsa'],
    pick: [
      ['rsa', 'You have n, e and c: it tries the known attacks.'],
      ['rsa-batch-gcd', 'Many public keys that may share a prime.'],
      ['cert-inspect', 'A certificate or PEM key to read.'],
      ['modcalc', 'Do the modular arithmetic yourself.'],
    ],
  },
];

export const guideTitle = (g: Guide): string => tOr(`ui.guide.${g.id}.title`, g.title);
export const guideWhen = (g: Guide, tool: string, fallback: string): string =>
  tOr(`ui.guide.${g.id}.${tool}`, fallback);

/** The guides a query brings up (a word or phrase of `on` appears in it), the first one only. */
export function guidesFor(query: string): Guide[] {
  const q = ` ${normalize(query).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  if (!q.trim()) return [];
  return GUIDES.filter((g) => g.on.some((w) => q.includes(` ${w} `))).slice(0, 1);
}

export function guideDefaultStrings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of GUIDES) {
    out[`ui.guide.${g.id}.title`] = g.title;
    for (const [tool, when] of g.pick) out[`ui.guide.${g.id}.${tool}`] = when;
  }
  return out;
}

/**
 * The guide's tools in the order that fits the query: when it asks to crack or recover a password
 * ("craquer un zip"), the password tools come first; otherwise the guide's own order.
 */
export function pickFor(g: Guide, query: string): Guide['pick'] {
  const words = queryWords(query);
  const cracking = (id: string) => placeOf(id)?.section.id === 'passwords';
  const wantsCrack = g.pick.some(([id]) => {
    const p = placeOf(id);
    return p && cracking(id) && words.some((w) => p.section.keys.includes(w));
  });
  if (!wantsCrack) return g.pick;
  return [...g.pick.filter(([id]) => cracking(id)), ...g.pick.filter(([id]) => !cracking(id))];
}
