// X.509 certificate reader (DER) — extracts identity, validity and the public key.
import { bitLength } from '../crypto/_bigint';
import { type Asn1Node, derInteger, oidToString, parseDer } from './_asn1';

export interface X509Rsa {
  n: bigint;
  e: bigint;
  bits: number;
}

export interface X509Cert {
  subject: string;
  issuer: string;
  notBefore: Date;
  notAfter: Date;
  serial: bigint;
  sigAlgOid: string;
  pubKeyAlgOid: string;
  rsa: X509Rsa | null;
  spkiDer: Uint8Array;
  raw: Uint8Array;
}

const RDN_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '1.2.840.113549.1.9.1': 'emailAddress',
};

function decodeString(n: Asn1Node): string {
  // UTF8String(12), PrintableString(19), IA5String(22), T61/Teletex(20), VisibleString(26) are byte-wise
  // compatible enough; BMPString(30) is UTF-16BE.
  if (n.tag === 30) {
    let s = '';
    for (let i = 0; i + 1 < n.content.length; i += 2)
      s += String.fromCharCode(((n.content[i] ?? 0) << 8) | (n.content[i + 1] ?? 0));
    return s;
  }
  if (n.tag === 12) return new TextDecoder('utf-8').decode(n.content);
  return new TextDecoder('latin1').decode(n.content);
}

function formatName(name: Asn1Node): string {
  if (name.tag !== 0x10) throw new Error('X.509: Name SEQUENCE expected');
  const parts: string[] = [];
  for (const rdn of name.children) {
    for (const atv of rdn.children) {
      const [oid, val] = atv.children;
      if (!oid || oid.tag !== 0x06 || !val)
        throw new Error('X.509: malformed AttributeTypeAndValue');
      const o = oidToString(oid.content);
      parts.push(`${RDN_NAMES[o] ?? o}=${decodeString(val)}`);
    }
  }
  return parts.join(', ');
}

function parseTime(n: Asn1Node): Date {
  const s = new TextDecoder('latin1').decode(n.content);
  let m: RegExpMatchArray | null;
  if (n.tag === 0x17) {
    m = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/);
    if (!m) throw new Error(`X.509: bad UTCTime "${s}"`);
    const yy = Number(m[1]);
    return new Date(
      Date.UTC(
        yy >= 50 ? 1900 + yy : 2000 + yy,
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? 0),
      ),
    );
  }
  if (n.tag === 0x18) {
    m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/);
    if (!m) throw new Error(`X.509: bad GeneralizedTime "${s}"`);
    return new Date(
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? 0),
      ),
    );
  }
  throw new Error(`X.509: unexpected time tag ${n.tag}`);
}

function at(nodes: Asn1Node[], i: number, what: string): Asn1Node {
  const n = nodes[i];
  if (!n) throw new Error(`X.509: missing ${what}`);
  return n;
}

export function parseCertificate(der: Uint8Array): X509Cert {
  const cert = parseDer(der);
  if (cert.tag !== 0x10 || cert.children.length < 3)
    throw new Error('X.509: Certificate SEQUENCE expected');
  const tbs = at(cert.children, 0, 'tbsCertificate');
  if (tbs.tag !== 0x10) throw new Error('X.509: tbsCertificate SEQUENCE expected');
  const f = tbs.children;
  const first = f[0];
  const i = first && first.cls === 2 && first.tag === 0 ? 1 : 0; // [0] version
  if (f.length < i + 6) throw new Error('X.509: tbsCertificate too short');
  const serial = derInteger(at(f, i, 'serial'));
  const sigAlg = at(at(f, i + 1, 'signature algorithm').children, 0, 'signature algorithm OID');
  if (sigAlg.tag !== 0x06) throw new Error('X.509: missing signature algorithm');
  const issuer = formatName(at(f, i + 2, 'issuer'));
  const validity = at(f, i + 3, 'validity');
  if (validity.children.length < 2) throw new Error('X.509: malformed validity');
  const subject = formatName(at(f, i + 4, 'subject'));
  const spki = at(f, i + 5, 'SubjectPublicKeyInfo');
  const algo = at(spki.children, 0, 'public key algorithm');
  const bits = at(spki.children, 1, 'public key BIT STRING');
  const algoOid = at(algo.children, 0, 'public key algorithm OID');
  if (algo.tag !== 0x10 || algoOid.tag !== 0x06 || bits.tag !== 0x03) {
    throw new Error('X.509: malformed SubjectPublicKeyInfo');
  }
  const pubKeyAlgOid = oidToString(algoOid.content);
  let rsa: X509Rsa | null = null;
  if (pubKeyAlgOid === '1.2.840.113549.1.1.1') {
    if (bits.content.length < 1 || bits.content[0] !== 0)
      throw new Error('X.509: bad BIT STRING padding');
    const k = parseDer(bits.content.subarray(1));
    if (k.tag !== 0x10 || k.children.length < 2)
      throw new Error('X.509: RSAPublicKey SEQUENCE expected');
    const n = derInteger(at(k.children, 0, 'modulus'));
    rsa = { n, e: derInteger(at(k.children, 1, 'exponent')), bits: bitLength(n) };
  }
  return {
    subject,
    issuer,
    notBefore: parseTime(at(validity.children, 0, 'notBefore')),
    notAfter: parseTime(at(validity.children, 1, 'notAfter')),
    serial,
    sigAlgOid: oidToString(sigAlg.content),
    pubKeyAlgOid,
    rsa,
    spkiDer: der.subarray(spki.start, spki.end),
    raw: der,
  };
}
