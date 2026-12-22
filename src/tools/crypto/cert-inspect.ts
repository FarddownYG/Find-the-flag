import { defineTool, number } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { fromBase64, fromHex, toHex } from '../../lib/bytes';
import { parsePem } from '../forensics/_pem';
import { parseCertificate, type X509Cert } from '../forensics/_x509';
import { matchLibrary } from '../forensics/_tls-key-library';
import { modInv, toHexString } from './_bigint';
import { fermat } from './_rsa-factor';

const T = toolT('cert-inspect');

const SIG_ALGS: Record<string, string> = {
  '1.2.840.113549.1.1.5': 'sha1WithRSAEncryption',
  '1.2.840.113549.1.1.4': 'md5WithRSAEncryption',
  '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption',
  '1.2.840.113549.1.1.12': 'sha384WithRSAEncryption',
  '1.2.840.113549.1.1.13': 'sha512WithRSAEncryption',
  '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256',
  '1.2.840.10045.4.3.3': 'ecdsa-with-SHA384',
  '1.2.840.10045.4.3.4': 'ecdsa-with-SHA512',
  '1.3.101.112': 'Ed25519',
};
const KEY_ALGS: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.10045.2.1': 'EC',
  '1.3.101.112': 'Ed25519',
};
const oidName = (table: Record<string, string>, oid: string) =>
  table[oid] === undefined ? oid : `${table[oid]} (${oid})`;

interface Parsed {
  certs: X509Cert[];
  hasPrivateKey: boolean;
}

function derFromLoose(text: string): Uint8Array | null {
  const compact = text.replace(/\s+/g, '');
  if (compact === '') return null;
  const attempts: (() => Uint8Array)[] = [];
  if (/^[0-9a-fA-F:]+$/.test(compact) && compact.replace(/:/g, '').length % 2 === 0)
    attempts.push(() => fromHex(compact));
  if (/^[A-Za-z0-9+/_=-]+$/.test(compact)) attempts.push(() => fromBase64(compact));
  for (const attempt of attempts) {
    try {
      const der = attempt();
      if (der[0] === 0x30) return der;
    } catch {
      continue;
    }
  }
  return null;
}

function parseInput(text: string): Parsed {
  const ders: Uint8Array[] = [];
  let hasPrivateKey = false;
  if (text.includes('-----BEGIN')) {
    let blocks;
    try {
      blocks = parsePem(text);
    } catch (e) {
      throw new ToolError(
        T('error.badPem', { reason: e instanceof Error ? e.message : String(e) }),
      );
    }
    for (const b of blocks) {
      if (b.label.includes('CERTIFICATE')) ders.push(b.der);
      else if (b.label.includes('PRIVATE KEY')) hasPrivateKey = true;
    }
  } else {
    const der = derFromLoose(text);
    if (der) ders.push(der);
  }
  const certs: X509Cert[] = [];
  for (const der of ders) {
    try {
      certs.push(parseCertificate(der));
    } catch (e) {
      throw new ToolError(
        T('error.badCert', { reason: e instanceof Error ? e.message : String(e) }),
      );
    }
  }
  if (certs.length === 0) throw new ToolError(T('error.noCert'));
  return { certs, hasPrivateKey };
}

const shortHex = (h: string) => (h.length > 80 ? `${h.slice(0, 76)}...` : h);
const iso = (d: Date) => d.toISOString().replace('.000Z', 'Z');
const colon = (hex: string) => hex.replace(/(..)(?=.)/g, '$1:');

interface Weakness {
  notes: Output[];
  weak: boolean;
  factored: { p: bigint; q: bigint } | null;
}

function analyse(cert: X509Cert, crackSeconds: number): Weakness {
  const notes: Output[] = [];
  const note = (level: 'info' | 'warn' | 'error' | 'success', text: string) =>
    notes.push({ type: 'note', level, text });
  const rsa = cert.rsa;
  if (!rsa) return { notes, weak: false, factored: null };
  let weak = false;
  if (rsa.bits < 512) {
    weak = true;
    note('error', T('weak.tiny', { bits: rsa.bits }));
  } else if (rsa.bits < 1024) {
    weak = true;
    note('warn', T('weak.short', { bits: rsa.bits }));
  } else if (rsa.bits >= 2048) note('info', T('weak.ok', { bits: rsa.bits }));
  if (rsa.e === 3n) note('warn', T('weak.e3'));
  let factored: Weakness['factored'] = null;
  if (crackSeconds > 0) {
    // Close primes fall in the first few iterations whatever the size: a big key gets a short try.
    const rounds = rsa.bits <= 512 ? 1_000_000_000 : 1 << 16;
    const f = fermat(rsa.n, rounds, Date.now() + crackSeconds * 1000);
    if (f !== null) {
      const p = f;
      const q = rsa.n / f;
      factored = { p, q };
      weak = true;
      const d = modInv(rsa.e, (p - 1n) * (q - 1n));
      note(
        'error',
        T('weak.factored', { p: p.toString(10), q: q.toString(10) }) +
          (d === null ? '' : ` ${T('weak.rebuild', { d: d.toString(10) })}`),
      );
    }
  }
  return { notes, weak, factored };
}

async function section(
  cert: X509Cert,
  index: number,
  crackSeconds: number,
  now: number,
): Promise<{ outputs: Output[]; weakness: Weakness }> {
  const outputs: Output[] = [];
  const selfSigned = cert.subject === cert.issuer;
  const identity: [string, string][] = [
    [T('kv.subject'), cert.subject],
    [T('kv.issuer'), cert.issuer],
    [T('kv.selfSigned'), selfSigned ? T('yes') : T('no')],
    [T('kv.serial'), toHexString(cert.serial)],
    [T('kv.validity'), `${iso(cert.notBefore)} -> ${iso(cert.notAfter)}`],
    [T('kv.sigAlg'), oidName(SIG_ALGS, cert.sigAlgOid)],
    [T('kv.keyAlg'), oidName(KEY_ALGS, cert.pubKeyAlgOid)],
  ];
  outputs.push({
    type: 'kv',
    label: T('section.identity', { index: index + 1 }),
    entries: identity,
  });
  if (now > cert.notAfter.getTime())
    outputs.push({ type: 'note', level: 'warn', text: T('note.expired') });
  else if (now < cert.notBefore.getTime())
    outputs.push({ type: 'note', level: 'warn', text: T('note.notYet') });

  const weakness = analyse(cert, crackSeconds);
  if (cert.rsa) {
    const nHex = toHexString(cert.rsa.n);
    outputs.push({
      type: 'kv',
      label: T('section.key'),
      entries: [
        [T('kv.bits'), String(cert.rsa.bits)],
        [T('kv.exponent'), cert.rsa.e.toString(10)],
        [T('kv.modulusHex'), shortHex(colon(nHex))],
      ],
    });
    outputs.push({ type: 'text', label: T('kv.modulusHexFull'), value: nHex });
    outputs.push({ type: 'text', label: T('kv.modulusDec'), value: cert.rsa.n.toString(10) });
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(cert.spkiDer));
  outputs.push({
    type: 'kv',
    label: T('section.fingerprint'),
    entries: [[T('kv.spkiSha256'), toHex(new Uint8Array(digest))]],
  });
  if (cert.rsa) {
    const lib = matchLibrary(cert.rsa.n);
    if (lib)
      outputs.push({
        type: 'note',
        level: 'success',
        text: T('note.library', { label: lib.label }),
      });
  }
  outputs.push(...weakness.notes);
  return { outputs, weakness };
}

function verdict(cert: X509Cert, w: Weakness, now: number): string {
  const parts: string[] = [];
  parts.push(
    cert.rsa
      ? T('verdict.rsa', { bits: cert.rsa.bits })
      : T('verdict.other', { alg: oidName(KEY_ALGS, cert.pubKeyAlgOid) }),
  );
  if (cert.subject === cert.issuer) parts.push(T('verdict.selfSigned'));
  const expired = now > cert.notAfter.getTime() || now < cert.notBefore.getTime();
  parts.push(expired ? T('verdict.invalidDates') : T('verdict.valid'));
  if (w.factored) parts.push(T('verdict.factored'));
  else if (w.weak) parts.push(T('verdict.weak'));
  else if (cert.rsa) parts.push(T('verdict.notFactored'));
  return parts.join(' - ');
}

export default defineTool({
  id: 'cert-inspect',
  category: 'crypto',
  input: 'text',
  name: 'X.509 certificate inspector',
  description:
    'Reads a PEM or DER X.509 certificate chain: identity, validity, RSA modulus, SPKI fingerprint and weak-key checks.',
  placeholder: 'Paste a PEM certificate (-----BEGIN CERTIFICATE-----), or base64/hex DER',
  tags: [
    'x509',
    'certificate',
    'cert',
    'pem',
    'der',
    'rsa',
    'ssl',
    'tls',
    'server.pem',
    'asn1',
    'spki',
    'fingerprint',
  ],
  options: {
    crack: number('Weak-key crack budget (s)', 2, {
      min: 0,
      max: 20,
      hint: 'Bounded Fermat/close-prime factorisation of a small modulus. A generic >=1024-bit key is not attacked.',
    }),
  },
  examples: [
    {
      label: '512-bit self-signed cert',
      input:
        '-----BEGIN CERTIFICATE-----\nMIIBqTCCAVOgAwIBAgIUa4kJenzmD9ZSIfYf92HLjOwdsBAwDQYJKoZIhvcNAQEL\nBQAwKTEZMBcGA1UEAwwQZnRmLWRlbW8uZXhhbXBsZTEMMAoGA1UECgwDRlRGMB4X\nDTI2MTIwOTE0MzcwNFoXDTM2MTIwNjE0MzcwNFowKTEZMBcGA1UEAwwQZnRmLWRl\nbW8uZXhhbXBsZTEMMAoGA1UECgwDRlRGMFwwDQYJKoZIhvcNAQEBBQADSwAwSAJB\nAOENMXGwbJxiS/ND1ur6GjP1QHKHkyIE3g7vGq2njs6FE8fcfSN3LPUzu1x6yNDR\nVifCCQhRczsWW0NZQrRjDVcCAwEAAaNTMFEwHQYDVR0OBBYEFA34gkDAPN2suA1R\nQyFhiCNphQMpMB8GA1UdIwQYMBaAFA34gkDAPN2suA1RQyFhiCNphQMpMA8GA1Ud\nEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADQQCQWIp5bGasZyfg3CpqagJ7yOoM\nixRciDbhd0FJ91mGvSx1c0PaB601RtNlQqB2n9gpcj5ah0nAgpda2/m0rcAh\n-----END CERTIFICATE-----\n',
      expect: '512',
    },
  ],
  detect({ text }) {
    return text && /-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----/.test(text)
      ? { score: 0.95 }
      : null;
  },
  async run(text, { crack }) {
    const { certs, hasPrivateKey } = parseInput(text);
    const now = Date.now();
    const sections: Output[] = [];
    let first: { cert: X509Cert; w: Weakness } | null = null;
    for (const [i, cert] of certs.entries()) {
      const s = await section(cert, i, crack, now);
      if (i === 0) first = { cert, w: s.weakness };
      sections.push(...s.outputs);
    }
    const out: Output[] = [];
    if (first)
      out.push({
        type: 'note',
        level: first.w.weak ? 'warn' : 'info',
        text: verdict(first.cert, first.w, now),
      });
    if (certs.length > 1)
      out.push({ type: 'note', level: 'info', text: T('note.chain', { count: certs.length }) });
    if (hasPrivateKey) out.push({ type: 'note', level: 'warn', text: T('note.privateKey') });
    return [...out, ...sections];
  },
});
