/**
 * TLS session decryptor — single entry: drop a capture, get the decrypted application data.
 *
 * Wires the TLS building blocks (pcap reader, stream reassembly, handshake parser, RSA key finder,
 * keylog parser, record decryption) behind one input. The key is taken from the user (RSA key or
 * SSLKEYLOGFILE), from the built-in library of well-known test keys, or recovered locally from a
 * weak modulus within a bounded budget.
 */
import { defineTool, file, number } from '../../core/define';
import type { FileInput, Output } from '../../core/types';
import { buildWriteup } from '../../core/writeup';
import { toolT } from '../../i18n/tool-text';
import { isValidUtf8, latin1Decode, printableRatio, toHex, utf8Decode } from '../../lib/bytes';
import { decodePacket, FragmentTable } from './_pcap-decode';
import { readCapture } from './_pcap-read';
import { buildStreams, type Stream } from './_pcap-streams';
import {
  decryptTlsSession,
  decryptTlsSessionWithMaster,
  type TlsDecryptResult,
} from './_tls-decrypt';
import { findRsaKey, type KeyFindResult } from './_tls-key-finder';
import {
  hasTls13Secrets,
  masterForClientRandom,
  parseKeylog,
  type KeylogEntry,
} from './_tls-keylog';
import { parseTls, type TlsParse } from './_tls-handshake';
import { decryptTls13 } from './_tls13';

const T = toolT('tls-decrypt');

const FLAG_PATTERNS: RegExp[] = [/FTF\{[^}]*\}/, /flag\{[^}]*\}/i, /[A-Za-z0-9_]+\{[^}]{3,}\}/];
const MAX_SHOWN = 4096;

const VERSIONS: Record<number, string> = {
  0x0300: 'SSLv3',
  0x0301: 'TLSv1.0',
  0x0302: 'TLSv1.1',
  0x0303: 'TLSv1.2',
  0x0304: 'TLSv1.3',
};

function versionName(v: number, tls13 = false): string {
  if (tls13) return 'TLS 1.3';
  return VERSIONS[v] ?? `0x${v.toString(16).padStart(4, '0')}`;
}

function findFlag(text: string): string | null {
  for (const re of FLAG_PATTERNS) {
    const m = re.exec(text);
    if (m) return m[0];
  }
  return null;
}

function hexDump(b: Uint8Array, max = 256): string {
  const n = Math.min(b.length, max);
  const lines: string[] = [];
  for (let i = 0; i < n; i += 16) {
    const row = b.subarray(i, Math.min(n, i + 16));
    const ascii = Array.from(row, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '.')).join(
      '',
    );
    lines.push(`${i.toString(16).padStart(6, '0')}  ${toHex(row, ' ').padEnd(47)}  ${ascii}`);
  }
  if (b.length > n) lines.push('...');
  return lines.join('\n');
}

/** Printable bytes as text (utf8, else latin1), anything else as a short hexdump. */
function render(b: Uint8Array): string {
  if (b.length === 0) return '';
  const shown = b.subarray(0, MAX_SHOWN);
  const suffix = b.length > MAX_SHOWN ? '\n...' : '';
  if (printableRatio(shown) > 0.85) {
    return (isValidUtf8(shown) ? utf8Decode(shown) : latin1Decode(shown)) + suffix;
  }
  return hexDump(b);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

interface KeyInput {
  keylog: KeylogEntry[] | null;
  keyDer: Uint8Array | null;
}

function sniffKey(key: FileInput | null): KeyInput {
  if (!key || key.bytes.length === 0) return { keylog: null, keyDer: null };
  const candidates = [utf8Decode(key.bytes), latin1Decode(key.bytes)];
  for (const text of candidates) {
    if (/CLIENT_RANDOM |CLIENT_TRAFFIC_SECRET|SERVER_TRAFFIC_SECRET|EXPORTER_SECRET/.test(text)) {
      return { keylog: parseKeylog(text), keyDer: null };
    }
  }
  return { keylog: null, keyDer: key.bytes };
}

interface Flow {
  stream: Stream;
  parse: TlsParse;
}

function label(s: Stream): string {
  return `${s.clientIp}:${s.clientPort} → ${s.serverIp}:${s.serverPort}`;
}

/**
 * Where TLS starts in one direction: at 0, or after the clear-text lines of a proxy CONNECT or a
 * STARTTLS. Looks for a handshake record that opens with a ClientHello (1) or a ServerHello (2).
 */
function helloAt(b: Uint8Array, type: 1 | 2): number {
  const at = (i: number) =>
    b[i] === 0x16 && b[i + 1] === 3 && b[i + 2]! <= 4 && b[i + 5] === type && b[i + 6] === 0;
  // Only text can come first: anything else is not a TLS session that starts late.
  for (let i = 0; i < Math.min(b.length, 16384); i++) {
    if (at(i)) return i;
    if (b[i]! >= 0x80 || (b[i]! < 0x20 && b[i] !== 13 && b[i] !== 10 && b[i] !== 9)) return 0;
  }
  return 0;
}

function sourceLabel(res: KeyFindResult | null, viaKeylog: boolean): string {
  if (viaKeylog) return T('source.keylog');
  if (!res) return T('source.none');
  if (res.source === 'provided') return T('source.provided');
  if (res.source === 'library') return T('source.library', { label: res.libraryLabel ?? '' });
  if (res.source === 'cracked') return T('source.cracked', { weakness: res.weakness ?? '' });
  return T('source.none');
}

async function analyseFlow(flow: Flow, input: KeyInput, budget: number): Promise<Output[]> {
  const { stream, parse } = flow;
  const hs = parse.handshake;
  const suite = hs.cipherSuite!;
  const out: Output[] = [];
  const ver = versionName(hs.version, suite.tls13);
  const lbl = label(stream);

  let result: TlsDecryptResult | null = null;
  let find: KeyFindResult | null = null;
  let viaKeylog = false;
  const notes: Output[] = [];

  if (input.keylog) {
    viaKeylog = true;
    if (suite.tls13) {
      const r13 = await decryptTls13(parse, input.keylog);
      result = { ok: r13.ok, reason: r13.reason, c2sPlain: r13.c2sPlain, s2cPlain: r13.s2cPlain };
    }
    const master = hs.clientRandom ? masterForClientRandom(input.keylog, hs.clientRandom) : null;
    if (suite.tls13) {
      // handled above
    } else if (master) {
      result = await decryptTlsSessionWithMaster(parse, master);
    } else if (hasTls13Secrets(input.keylog)) {
      notes.push({ type: 'note', level: 'warn', text: T('note.tls13') });
    } else {
      notes.push({ type: 'note', level: 'warn', text: T('note.keylogNoMatch') });
    }
  } else if (suite.tls13) {
    notes.push({ type: 'note', level: 'warn', text: T('note.needKeylog13') });
  } else if (suite.kx !== 'RSA') {
    notes.push({ type: 'note', level: 'warn', text: T('note.needKeylog', { kx: suite.kx }) });
  } else if (!hs.serverCert?.rsa) {
    notes.push({ type: 'note', level: 'warn', text: T('note.nonRsaCert') });
  } else {
    find = await findRsaKey(hs.serverCert.rsa, {
      providedKeyDer: input.keyDer ?? undefined,
      budgetMs: Math.max(0, budget) * 1000,
    });
    if (find.key && find.modulusVerified) result = await decryptTlsSession(parse, find.key);
  }

  const c2s = result?.ok ? (result.c2sPlain ?? new Uint8Array(0)) : null;
  const s2c = result?.ok ? (result.s2cPlain ?? new Uint8Array(0)) : null;
  const c2sText = c2s ? render(c2s) : '';
  const s2cText = s2c ? render(s2c) : '';
  const flag = findFlag(`${s2cText}\n${c2sText}`);
  const decrypted = result?.ok === true && (c2s?.length ?? 0) + (s2c?.length ?? 0) > 0;

  // (1) Verdict first.
  if (decrypted) {
    const src = sourceLabel(find, viaKeylog);
    out.push({
      type: 'note',
      level: 'success',
      text: flag ? T('verdict.flag', { ver, lbl, src, flag }) : T('verdict.ok', { ver, lbl, src }),
    });
  } else if (find && !find.key) {
    out.push({
      type: 'note',
      level: 'info',
      text: T('verdict.noKey', { ver, lbl, bits: hs.serverCert?.rsa?.bits ?? 0 }),
    });
  } else {
    out.push({
      type: 'note',
      level: 'warn',
      text: T('verdict.fail', { ver, lbl, reason: result?.reason ?? '' }),
    });
  }

  // (2) Session.
  const entries: [string, string][] = [
    [T('kv.version'), ver],
    [T('kv.suite'), suite.name],
    [T('kv.kx'), suite.kx],
  ];
  if (hs.sni) entries.push([T('kv.sni'), hs.sni]);
  entries.push([T('kv.keySource'), sourceLabel(find, viaKeylog)]);
  if (find) entries.push([T('kv.modulus'), find.modulusVerified ? T('value.yes') : T('value.no')]);
  out.push({ type: 'kv', label: `${T('label.session')} — ${lbl}`, entries });

  // (3) Decrypted stream and flag.
  if (decrypted) {
    if (flag) out.push({ type: 'kv', label: T('label.flag'), entries: [[T('kv.flag'), flag]] });
    if (s2c && s2c.length > 0) out.push({ type: 'text', label: T('label.s2c'), value: s2cText });
    if (c2s && c2s.length > 0) out.push({ type: 'text', label: T('label.c2s'), value: c2sText });
  }
  if (result && !result.ok) {
    out.push({
      type: 'note',
      level: 'warn',
      text: T('note.decryptFailed', { reason: result.reason ?? '' }),
    });
    if (suite.aead && !suite.tls13) out.push({ type: 'note', level: 'info', text: T('note.gcm') });
  }
  out.push(...notes);

  // (4) How it was found.
  const rsa = hs.serverCert?.rsa;
  const sections: { heading: string; body: string }[] = [];
  if (hs.serverCert) {
    sections.push({
      heading: T('wu.cert'),
      body: [
        rsa ? `N (${rsa.bits} bits) = ${truncate(rsa.n.toString(10), 60)}` : '',
        `Subject: ${hs.serverCert.subject}`,
      ]
        .filter(Boolean)
        .join('\n'),
    });
  }
  if (find) {
    sections.push({
      heading: T('wu.key'),
      body: [sourceLabel(find, false), ...find.steps.map((s) => `- ${s}`)].join('\n'),
    });
  }
  if (result?.ok) {
    const lines = [`${suite.name} (${ver})`];
    if (result.preMaster) lines.push(`pre-master: ${result.preMaster.length} bytes`);
    if (result.masterSecret) lines.push(`master: ${result.masterSecret.length} bytes`);
    sections.push({ heading: T('wu.decrypt'), body: lines.join('\n') });
  }
  if (sections.length > 0) {
    out.push({ type: 'text', label: T('label.how'), value: buildWriteup(sections) });
  }

  // (5) Key not found: factorisation help.
  if (find && !find.key) {
    out.push({
      type: 'kv',
      label: T('label.factorisation'),
      entries: [
        ['N', truncate(find.nDecimal, 60)],
        [T('kv.bits'), String(rsa?.bits ?? 0)],
      ],
    });
    out.push({ type: 'text', label: T('label.nFull'), value: find.nDecimal });
    out.push({ type: 'text', label: T('label.factordb'), value: find.factordbCommand });
    if (find.steps.length > 0) {
      out.push({
        type: 'text',
        label: T('label.tried'),
        value: find.steps.map((s) => `- ${s}`).join('\n'),
      });
    }
  }

  // (6) Warnings.
  for (const w of find?.warnings ?? []) out.push({ type: 'note', level: 'warn', text: w });
  return out;
}

export default defineTool({
  id: 'tls-decrypt',
  category: 'forensics',
  input: 'bytes',
  name: 'TLS session decryptor',
  description:
    'Decrypt a TLS session from a capture: use a supplied RSA key or keylog, a known test key from the library, or recover a weak RSA key locally.',
  placeholder: 'Drop a pcap/pcapng capturing a TLS session',
  tags: [
    'tls',
    'ssl',
    'pcap',
    'rsa',
    'decrypt',
    'premaster',
    'keylog',
    'sslkeylogfile',
    'https',
    'server.pem',
    'weak key',
  ],
  options: {
    key: file('Private key or keylog (.pem/.der/.key/.keylog)', 'bytes', {
      hint: 'RSA private key (PEM/DER) to decrypt an RSA-kx session, or an SSLKEYLOGFILE (works for DHE/ECDHE too). Its modulus is checked against the certificate before use.',
    }),
    budget: number('Weak-key crack budget (s)', 3, {
      min: 0,
      max: 30,
      hint: 'Local, bounded factorisation (Fermat/close primes, small factors). A generic 512-bit modulus cannot be factored in-browser — factordb command is shown instead.',
    }),
  },
  examples: [
    {
      label: 'Known test key from the library',
      input: { sample: 'tls-rsa-library.pcap' },
      expect: 'FTF{',
    },
  ],
  async run({ bytes }, { key, budget }) {
    const cap = readCapture(bytes);
    const frags = new FragmentTable();
    const streams = buildStreams(cap.packets.map((p) => decodePacket(p, frags))).filter(
      (s) => s.transport === 'TCP',
    );

    const flows: Flow[] = [];
    const unknown: Output[] = [];
    for (const stream of streams) {
      const parse = parseTls(
        stream.c2s.subarray(helloAt(stream.c2s, 1)),
        stream.s2c.subarray(helloAt(stream.s2c, 2)),
      );
      const hs = parse.handshake;
      if (hs.cipherSuite) flows.push({ stream, parse });
      else if (hs.serverRandom)
        unknown.push({
          type: 'note',
          level: 'warn',
          text: T('verdict.fail', {
            ver: versionName(hs.version),
            lbl: label(stream),
            reason: parse.warnings.find((w) => w.startsWith('unknown cipher')) ?? '',
          }),
        });
    }

    if (flows.length === 0 && unknown.length === 0) {
      const ports = [...new Set(streams.map((s) => s.serverPort))].join(', ') || '-';
      return [
        {
          type: 'note',
          level: 'warn',
          text: T('verdict.noTls', { packets: cap.packets.length, streams: streams.length, ports }),
        },
        {
          type: 'kv',
          label: T('label.checked'),
          entries: [
            [T('kv.packets'), String(cap.packets.length)],
            [T('kv.tcpStreams'), String(streams.length)],
            [T('kv.ports'), ports],
          ],
        },
      ];
    }

    const input = sniffKey(key);
    const out: Output[] = [...unknown];
    for (const flow of flows) out.push(...(await analyseFlow(flow, input, budget)));
    return out;
  },
});
