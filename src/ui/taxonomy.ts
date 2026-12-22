/**
 * How the tool list is arranged for people: sections (what you have or want to do) split into
 * groups, each tool in exactly one place (asserted by taxonomy.test.ts, so a new tool must be
 * placed here). This is presentation only: a tool's `category` (its folder, glyph and docs
 * heading) does not change, and neither does its URL.
 *
 * `keys` are everyday words (French and English, accents ignored) that make a whole section or
 * group come up in the search: "craquer un zip" finds the ZIP group even though no tool name
 * says "craquer". Names and blurbs are translated under ui.tax.*.
 */
import { tOr } from '../i18n';

export interface TaxGroup {
  id: string;
  name: string;
  keys: string[];
  tools: string[];
}

export interface TaxSection {
  id: string;
  name: string;
  blurb: string;
  keys: string[];
  groups: TaxGroup[];
}

export const SECTIONS: TaxSection[] = [
  {
    id: 'identify',
    name: 'Identify something unknown',
    blurb: 'Not sure what you have? Start here.',
    keys: ['identify', 'identifier', 'unknown', 'inconnu', 'quoi', 'what', 'detect', 'detecter'],
    groups: [
      {
        id: 'text',
        name: 'A text or a string',
        keys: ['texte', 'text', 'chaine', 'string'],
        tools: ['auto-decode', 'cipher-identify', 'hash-identify', 'letter-digit'],
      },
      {
        id: 'file',
        name: 'A file',
        keys: ['fichier', 'file', 'extension', 'format'],
        tools: ['file-type', 'binary-analyzer'],
      },
    ],
  },
  {
    id: 'encoding',
    name: 'Decode and convert',
    blurb: 'Bases, character codes, alphabets, numbers and dates.',
    keys: ['decode', 'decoder', 'encode', 'encoder', 'convert', 'convertir', 'conversion'],
    groups: [
      {
        id: 'bases',
        name: 'Bases (Base64, hex, binary…)',
        keys: ['base', 'bases'],
        tools: [
          'base-convert',
          'base64',
          'base32',
          'hex',
          'binary',
          'base58',
          'base85',
          'base62',
          'base36',
          'base45',
          'base91',
          'base100',
          'number-base',
        ],
      },
      {
        id: 'chars',
        name: 'Characters and web encodings',
        keys: ['caractere', 'character', 'web', 'unicode', 'escape'],
        tools: [
          'charcode',
          'ascii-table',
          'url',
          'html-entities',
          'unicode-escape',
          'quoted-printable',
          'uuencode',
          'punycode',
        ],
      },
      {
        id: 'alphabets',
        name: 'Alphabets and signal codes',
        keys: ['alphabet', 'code', 'signal'],
        tools: ['morse', 'nato', 'braille', 'phone-keypad', 'bubblebabble'],
      },
      {
        id: 'numbers',
        name: 'Numbers, dates and text',
        keys: ['nombre', 'number', 'date', 'heure', 'time', 'calcul', 'calculator', 'calculatrice'],
        tools: ['prog-calc', 'timestamp', 'text-transform'],
      },
    ],
  },
  {
    id: 'classical',
    name: 'Classical ciphers',
    blurb: 'Caesar, Vigenère, substitution, grids and transpositions.',
    keys: ['chiffre', 'cipher', 'chiffrement', 'classique', 'classical', 'dechiffrer'],
    groups: [
      {
        id: 'letters',
        name: 'Letter shifts and substitutions',
        keys: ['decalage', 'shift', 'substitution', 'rot'],
        tools: ['frequency', 'caesar', 'vigenere', 'substitution', 'affine', 'atbash', 'bacon'],
      },
      {
        id: 'grids',
        name: 'Grids and squares',
        keys: ['grille', 'grid', 'carre', 'square'],
        tools: ['polybius', 'playfair', 'bifid', 'nihilist', 'adfgvx', 'hill'],
      },
      {
        id: 'transposition',
        name: 'Transpositions and machines',
        keys: ['transposition', 'machine'],
        tools: ['rail-fence', 'columnar', 'enigma'],
      },
      {
        id: 'symbols',
        name: 'Symbols and repeated words',
        keys: ['symbole', 'symbol', 'franc-macon', 'freemason', 'dessin', 'pictogramme'],
        tools: ['symbol-ciphers', 'symbol-words'],
      },
    ],
  },
  {
    id: 'modern',
    name: 'Modern crypto',
    blurb: 'XOR, AES, RSA, hashes, certificates.',
    keys: ['crypto', 'cryptographie', 'moderne', 'modern'],
    groups: [
      {
        id: 'symmetric',
        name: 'XOR and symmetric ciphers',
        keys: ['symetrique', 'symmetric', 'cle', 'key'],
        tools: ['xor', 'symmetric', 'angecryption'],
      },
      {
        id: 'rsa',
        name: 'RSA and big numbers',
        keys: ['rsa', 'modulo', 'premier', 'prime'],
        tools: ['rsa', 'rsa-batch-gcd', 'modcalc'],
      },
      {
        id: 'hashes',
        name: 'Hashes',
        keys: ['hash', 'hachage', 'empreinte', 'digest'],
        tools: ['hash', 'hash-extender'],
      },
      {
        id: 'certs',
        name: 'Certificates and TLS',
        keys: ['certificat', 'certificate', 'tls', 'ssl', 'https'],
        tools: ['cert-inspect', 'tls-decrypt'],
      },
    ],
  },
  {
    id: 'passwords',
    name: 'Recover a password',
    blurb: 'Protected ZIP, PDF, system hashes, Wi-Fi, Windows and Kerberos logins.',
    keys: [
      'password',
      'passwords',
      'passe',
      'mdp',
      'crack',
      'craquer',
      'cracker',
      'craquage',
      'casser',
      'bruteforce',
      'brute',
      'wordlist',
      'hashcat',
      'john',
      'recuperer',
      'recover',
    ],
    groups: [
      {
        id: 'files',
        name: 'Protected files',
        keys: ['zip', 'pdf', 'archive', 'protege', 'protected', 'fichier'],
        tools: ['zipcrypto-crack', 'zip-aes-crack', 'pdf-crack'],
      },
      {
        id: 'system',
        name: 'System password hashes',
        keys: ['shadow', 'linux', 'windows', 'sam', 'ntlm', 'md5', 'sha1', 'sha256'],
        tools: ['hash-crack', 'shadow-crack', 'ntlm-crack'],
      },
      {
        id: 'network',
        name: 'Logins seen in a capture',
        keys: ['wifi', 'wpa', 'kerberos', 'capture', 'reseau', 'network'],
        tools: ['wpa-handshake', 'ntlm-hashes', 'kerberos-extract'],
      },
    ],
  },
  {
    id: 'image',
    name: 'Hidden in an image',
    blurb: 'Pixels, bit planes, LSB, metadata, QR and barcodes.',
    keys: ['image', 'photo', 'picture', 'png', 'jpg', 'jpeg', 'gif', 'stego', 'steganographie'],
    groups: [
      {
        id: 'overview',
        name: 'Look at everything first',
        keys: ['tout', 'everything', 'apercu', 'overview'],
        tools: ['image-lab', 'image-analyzer'],
      },
      {
        id: 'pixels',
        name: 'Pixels and colours',
        keys: ['pixel', 'couleur', 'colour', 'color', 'canal', 'channel'],
        tools: ['bit-planes', 'channel-reveal', 'color-inspector', 'image-combine'],
      },
      {
        id: 'extract',
        name: 'Extract a hidden message',
        keys: ['lsb', 'extraire', 'extract', 'cache', 'cachee', 'hidden', 'message'],
        tools: ['lsb', 'steganalysis', 'pvd', 'emd', 'pit'],
      },
      {
        id: 'structure',
        name: 'Metadata and file structure',
        keys: ['exif', 'metadonnees', 'metadata', 'gps', 'chunk', 'repair', 'reparer', 'casse'],
        tools: ['metadata', 'image-structure', 'png-surgeon'],
      },
      {
        id: 'codes',
        name: 'QR codes, barcodes and printer dots',
        keys: ['qr', 'barcode', 'code-barre', 'imprimante', 'printer'],
        tools: ['qr', 'barcode', 'barcode-pattern', 'printer-dots', 'docucolor'],
      },
    ],
  },
  {
    id: 'text',
    name: 'Hidden in a text',
    blurb: 'Invisible characters, lookalikes, spaces, padding.',
    keys: ['texte', 'text', 'invisible', 'cache', 'cachee', 'hidden', 'stego'],
    groups: [
      {
        id: 'all',
        name: 'Hidden text',
        keys: ['espace', 'space', 'caractere', 'character', 'unicode'],
        tools: [
          'text-analyzer',
          'zero-width',
          'unicode-hidden',
          'whitespace',
          'basen-padding',
          'case-stego',
        ],
      },
    ],
  },
  {
    id: 'audio',
    name: 'Sound',
    blurb: 'Spectrogram, hidden data, Morse, phone tones, SSTV.',
    keys: ['audio', 'son', 'sound', 'wav', 'mp3', 'musique', 'music', 'enregistrement'],
    groups: [
      {
        id: 'hidden',
        name: 'Hidden in a recording',
        keys: ['cache', 'cachee', 'hidden', 'spectre', 'spectrum'],
        tools: ['spectrogram', 'audio-stego', 'audio-lab'],
      },
      {
        id: 'signals',
        name: 'Signals to decode',
        keys: ['signal', 'bip', 'beep', 'telephone', 'phone', 'radio'],
        tools: ['morse-audio', 'dtmf', 'sstv'],
      },
    ],
  },
  {
    id: 'files',
    name: 'Files and forensics',
    blurb: 'Archives, carving, hex, strings, executables, PDF, databases.',
    keys: ['fichier', 'file', 'forensic', 'forensics', 'forensique'],
    groups: [
      {
        id: 'archives',
        name: 'Open archives and nested files',
        keys: ['archive', 'zip', 'tar', 'gzip', 'extraire', 'extract', 'ouvrir', 'open'],
        tools: ['extract', 'archive', 'carve'],
      },
      {
        id: 'bytes',
        name: 'Read the bytes',
        keys: ['octet', 'byte', 'hex', 'binaire', 'binary', 'texte', 'random', 'aleatoire'],
        tools: ['hexdump', 'strings', 'entropy'],
      },
      {
        id: 'formats',
        name: 'Executables, documents and databases',
        keys: ['executable', 'exe', 'elf', 'pdf', 'document', 'base de donnees', 'database'],
        tools: ['exe-analyzer', 'pdf-analyzer', 'sqlite'],
      },
    ],
  },
  {
    id: 'network',
    name: 'Network',
    blurb: 'Captures, packets, USB, Wireshark filters, addresses.',
    keys: ['reseau', 'network', 'pcap', 'pcapng', 'capture', 'wireshark', 'paquet', 'packet'],
    groups: [
      {
        id: 'captures',
        name: 'Read a capture',
        keys: ['trame', 'frame', 'tcp', 'udp', 'http', 'dns', 'usb', 'clavier', 'keyboard'],
        tools: ['pcap', 'packet-decode', 'usb-hid', 'covert-channels', 'frame-analyzer'],
      },
      {
        id: 'helpers',
        name: 'Addresses and filters',
        keys: ['adresse', 'address', 'ip', 'mac', 'filtre', 'filter', 'subnet'],
        tools: ['wireshark-filter', 'ip-calc', 'oui-lookup'],
      },
    ],
  },
  {
    id: 'web',
    name: 'Web and code',
    blurb: 'Page sources, XSS, PHP, JWT, obfuscated scripts, esoteric languages.',
    keys: ['web', 'code', 'site', 'script', 'programme', 'program'],
    groups: [
      {
        id: 'web',
        name: 'Websites',
        keys: ['site', 'page', 'html', 'javascript', 'token', 'cookie'],
        tools: [
          'web-source',
          'jwt',
          'xss-workshop',
          'sqli-generator',
          'request-forge',
          'php-audit',
        ],
      },
      {
        id: 'code',
        name: 'Obfuscated and esoteric code',
        keys: ['obfusque', 'obfuscated', 'esoterique', 'esoteric', 'brainfuck', 'langage'],
        tools: ['js-deobfuscate', 'script-decode', 'esolang', 'whitespace-lang', 'piet'],
      },
    ],
  },
];

export const sectionName = (s: TaxSection): string => tOr(`ui.tax.${s.id}.name`, s.name);
export const sectionBlurb = (s: TaxSection): string => tOr(`ui.tax.${s.id}.blurb`, s.blurb);
export const groupName = (s: TaxSection, g: TaxGroup): string =>
  tOr(`ui.tax.${s.id}.${g.id}`, g.name);

/** Where a tool sits: its section and group (undefined for a tool not placed yet). */
const PLACE = new Map<string, { section: TaxSection; group: TaxGroup }>();
for (const section of SECTIONS)
  for (const group of section.groups)
    for (const id of group.tools) PLACE.set(id, { section, group });
export const placeOf = (id: string) => PLACE.get(id);

/** Every English string of the taxonomy, keyed like the translations (for i18n extraction). */
export function taxonomyDefaultStrings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of SECTIONS) {
    out[`ui.tax.${s.id}.name`] = s.name;
    out[`ui.tax.${s.id}.blurb`] = s.blurb;
    for (const g of s.groups) out[`ui.tax.${s.id}.${g.id}`] = g.name;
  }
  return out;
}
