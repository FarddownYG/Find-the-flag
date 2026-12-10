/**
 * The in-app index of password-recovery tools ("scripts de hack"): the subset of FTF tools that
 * extract a password hash, identify its hashcat mode / John format, crack the WEAK ones here, and
 * export the exact hashcat/John command plus a ready-to-run hash file for a real GPU run.
 *
 * This is DATA only: the page reads it and links to each tool by id. Nothing new runs here — each
 * row points at a tool that already ships. The prose mirrors docs/CRACKING.md, in app, so the
 * exportable commands and hash files are discoverable instead of buried in the tool list.
 *
 * Every `tool` id must exist in the registry (asserted by the test). Columns are translation keys
 * under `ui.cracking.item.<id>.*` with English fallbacks here.
 */

export interface CrackingTool {
  /** Registry tool id, used for the `#/tool/<id>` link. */
  tool: string;
  /** What you feed it. */
  input: string;
  /** What it pulls out. */
  extracts: string;
  /** What it can crack in the browser (weak only), or '' when export-only. */
  cracks: string;
  /** The offline command / file it exports. */
  exports: string;
}

/** Grouped so the page can show a heading per family. */
export interface CrackingGroup {
  id: string;
  title: string;
  tools: CrackingTool[];
}

export const CRACKING_GROUPS: CrackingGroup[] = [
  {
    id: 'network',
    title: 'Network captures',
    tools: [
      {
        tool: 'kerberos-extract',
        input: 'pcap / pcapng',
        extracts: 'Kerberos pre-auth, TGS-REP and AS-REP tickets',
        cracks: 'weak AS-REQ pre-auth (timestamp-verified)',
        exports: 'hashcat 7500 / 19600 / 18200 … + John',
      },
      {
        tool: 'ntlm-hashes',
        input: 'pcap with Windows authentication',
        extracts: 'NetNTLMv1 / NetNTLMv2 (NTLMSSP)',
        cracks: '',
        exports: 'hashcat 5500 / 5600',
      },
      {
        tool: 'wpa-handshake',
        input: 'Wi-Fi 802.11 capture',
        extracts: 'WPA/WPA2 4-way handshake + PMKID',
        cracks: '',
        exports: 'hashcat 22000 (hc22000 file)',
      },
    ],
  },
  {
    id: 'os-creds',
    title: 'OS credentials',
    tools: [
      {
        tool: 'ntlm-crack',
        input: 'pwdump / SAM (user:rid:LM:NT:::) or bare NT',
        extracts: 'LM, NT',
        cracks: 'weak NT (MD4 of UTF-16LE)',
        exports: 'hashcat 1000 / 3000 + John',
      },
      {
        tool: 'shadow-crack',
        input: '/etc/shadow',
        extracts: 'md5crypt, sha256crypt, sha512crypt, bcrypt, yescrypt',
        cracks: 'weak md5crypt / sha256crypt / sha512crypt',
        exports: 'hashcat 500 / 7400 / 1800 … + John',
      },
    ],
  },
  {
    id: 'files',
    title: 'Protected files',
    tools: [
      {
        tool: 'pdf-crack',
        input: 'password-protected PDF',
        extracts: 'pdf2john hash, empty user password',
        cracks: 'weak user password (key re-derived)',
        exports: 'hashcat 10400 / 10500 / 10600 / 10700 + John',
      },
      {
        tool: 'zip-aes-crack',
        input: 'WinZip AES archive',
        extracts: 'zip2john AES hash',
        cracks: 'weak password (HMAC-verified)',
        exports: 'hashcat 13600 + John',
      },
      {
        tool: 'zipcrypto-crack',
        input: 'legacy ZipCrypto archive + known plaintext',
        extracts: 'internal keys (Biham–Kocher)',
        cracks: 'decrypts without the password',
        exports: 'recovered plaintext files',
      },
    ],
  },
  {
    id: 'keys',
    title: 'Keys & tokens',
    tools: [
      {
        tool: 'cert-inspect',
        input: 'X.509 certificate (PEM/DER)',
        extracts: 'RSA modulus, SPKI, dates',
        cracks: 'weak key (library, Fermat, small factors)',
        exports: 'decimal N + factordb command',
      },
      {
        tool: 'rsa',
        input: 'RSA key / modulus',
        extracts: '',
        cracks: 'Fermat, Wiener, Håstad, common modulus, small e, dp/dq',
        exports: 'factors p·q',
      },
      {
        tool: 'rsa-batch-gcd',
        input: 'many RSA moduli',
        extracts: '',
        cracks: 'shared-prime GCD across the batch',
        exports: 'factors p·q',
      },
      {
        tool: 'jwt',
        input: 'JWT token',
        extracts: 'header, payload, algorithm',
        cracks: 'none, key confusion, weak HMAC secret',
        exports: 'hashcat 16500 command',
      },
    ],
  },
  {
    id: 'triage',
    title: 'Triage',
    tools: [
      {
        tool: 'hash-identify',
        input: 'one hash',
        extracts: 'likely type + hashcat mode / John format',
        cracks: '',
        exports: '',
      },
    ],
  },
];

/** Flat list of every referenced tool id (for tests and the registry check). */
export const CRACKING_TOOL_IDS = CRACKING_GROUPS.flatMap((g) => g.tools.map((t) => t.tool));
