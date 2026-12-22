/**
 * NTLM authentication from a capture: find the NTLMSSP challenge (type 2) and response (type 3)
 * exchanged over SMB, HTTP, LDAP, RPC..., pair them by connection, and build the hashcat line so
 * the password can be recovered with a wordlist — NetNTLMv2 (mode 5600) or NetNTLMv1 (mode 5500).
 * Pure: no DOM, no I/O. This reformats what is already in the capture; it cracks nothing.
 */
import { fromBase64, indexOfBytes, latin1Encode, toHex, u16le, u32le } from '../../lib/bytes';
import { analyze } from './_pcap-analyze';

const SIG = [0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00]; // "NTLMSSP\0"

interface Buf {
  len: number;
  off: number;
}
const buf = (b: Uint8Array, msg: number, field: number): Buf => ({
  len: u16le(b, msg + field),
  off: u32le(b, msg + field + 4),
});
const slice = (b: Uint8Array, msg: number, f: Buf): Uint8Array =>
  f.len && msg + f.off + f.len <= b.length
    ? b.slice(msg + f.off, msg + f.off + f.len)
    : new Uint8Array(0);

/**
 * A user or domain name: UTF-16LE when the message says so (NTLMSSP_NEGOTIATE_UNICODE). An old
 * client leaves the flags out (`unicode` undefined): then UTF-16LE when every other byte is zero,
 * else Latin-1.
 */
function name(b: Uint8Array, unicode: boolean | undefined): string {
  if (unicode && b.length % 2 === 0) return new TextDecoder('utf-16le').decode(b);
  if (b.length >= 2 && b.length % 2 === 0) {
    let utf16 = true;
    for (let i = 1; i < b.length; i += 2) if (b[i] !== 0) utf16 = false;
    if (utf16) {
      let s = '';
      for (let i = 0; i < b.length; i += 2) s += String.fromCharCode(b[i]!);
      return s;
    }
  }
  return Array.from(b, (c) => String.fromCharCode(c)).join('');
}

/** Offsets of every "NTLMSSP\0" signature in a buffer. */
function signatures(b: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 12 <= b.length; i++) {
    let ok = true;
    for (let j = 0; j < 8; j++)
      if (b[i + j] !== SIG[j]) {
        ok = false;
        break;
      }
    if (ok) out.push(i);
  }
  return out;
}

/** "NTLMSSP\0" in Base64, as HTTP, WinRM, SMTP and IMAP carry it. */
const B64_SIG = latin1Encode('TlRMTVNTUA');
const isB64 = (c: number | undefined): boolean =>
  c !== undefined &&
  ((c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0x2b ||
    c === 0x2f);

/** Every NTLMSSP message of a buffer, raw or in Base64: where it is, and the bytes to read. */
function tokens(b: Uint8Array): { at: number; buf: Uint8Array; off: number }[] {
  const out = signatures(b).map((off) => ({ at: off, buf: b, off }));
  for (let i = indexOfBytes(b, B64_SIG, 0); i >= 0;) {
    let end = i;
    while (isB64(b[end])) end++;
    const run = b.subarray(i, end - ((end - i) % 4 === 1 ? 1 : 0));
    const text = Array.from(run, (c) => String.fromCharCode(c)).join('');
    out.push({ at: i, buf: fromBase64(text), off: 0 });
    i = indexOfBytes(b, B64_SIG, end);
  }
  return out.sort((x, y) => x.at - y.at);
}

export interface NtlmLine {
  kind: 'NetNTLMv2' | 'NetNTLMv1';
  mode: 5600 | 5500;
  user: string;
  domain: string;
  line: string;
  /** Stream the exchange was found in. */
  stream: number;
  /** Where the challenge and response came from. */
  server: string;
  client: string;
}

export interface NtlmProblem {
  stream: number;
  text: 'responseNoChallenge' | 'challengeNoResponse';
}

export interface NtlmResult {
  lines: NtlmLine[];
  problems: NtlmProblem[];
  /** NTLMSSP messages seen, by type. */
  counts: { negotiate: number; challenge: number; authenticate: number };
}

interface Msg {
  type: number;
  challenge?: Uint8Array;
  user?: string;
  domain?: string;
  lm?: Uint8Array;
  nt?: Uint8Array;
  from: 'client' | 'server';
}

function parse(b: Uint8Array, off: number, from: 'client' | 'server'): Msg | null {
  if (off + 12 > b.length) return null;
  const type = u32le(b, off + 8);
  if (type === 2) {
    if (off + 32 > b.length) return null;
    return { type, challenge: b.slice(off + 24, off + 32), from };
  }
  if (type === 3) {
    if (off + 44 > b.length) return null;
    const lm = slice(b, off, buf(b, off, 12));
    const nt = slice(b, off, buf(b, off, 20));
    // The flags sit at 60; a message whose data starts before 64 predates them.
    const dataAt = Math.min(...[12, 20, 28, 36].map((f) => buf(b, off, f).off || Infinity));
    const unicode =
      dataAt >= 64 && off + 64 <= b.length ? (u32le(b, off + 60) & 1) === 1 : undefined;
    const domain = name(slice(b, off, buf(b, off, 28)), unicode);
    const user = name(slice(b, off, buf(b, off, 36)), unicode);
    if (!nt.length) return null;
    return { type, user, domain, lm, nt, from };
  }
  return { type, from };
}

export function extractNtlm(bytes: Uint8Array): NtlmResult {
  const a = analyze(bytes);
  const lines: NtlmLine[] = [];
  const problems: NtlmProblem[] = [];
  const counts = { negotiate: 0, challenge: 0, authenticate: 0 };
  const seen = new Set<string>();
  for (const s of a.streams) {
    // Messages in capture order (blocks are ordered), so a challenge precedes its response.
    const msgs: Msg[] = [];
    for (const blk of s.blocks) {
      const from = blk.dir === 0 ? 'client' : 'server';
      for (const t of tokens(blk.data)) {
        const m = parse(t.buf, t.off, from);
        if (m) msgs.push(m);
      }
    }
    for (const m of msgs) {
      if (m.type === 1) counts.negotiate++;
      else if (m.type === 2) counts.challenge++;
      else if (m.type === 3) counts.authenticate++;
    }
    let challenge: Uint8Array | null = null;
    let used = false;
    let sawResponse = false;
    for (const m of msgs) {
      if (m.type === 2) {
        challenge = m.challenge!;
        used = false;
      } else if (m.type === 3) {
        sawResponse = true;
        if (!challenge) {
          problems.push({ stream: s.index, text: 'responseNoChallenge' });
          continue;
        }
        const line = build(m, challenge, s.index, s.serverIp, s.clientIp);
        if (line && !seen.has(line.line)) {
          seen.add(line.line);
          lines.push(line);
        }
        used = true;
      }
    }
    if (challenge && !used && !sawResponse)
      problems.push({ stream: s.index, text: 'challengeNoResponse' });
  }
  return { lines, problems, counts };
}

function build(
  m: Msg,
  challenge: Uint8Array,
  stream: number,
  server: string,
  client: string,
): NtlmLine | null {
  const nt = m.nt!;
  const user = m.user ?? '';
  const domain = m.domain ?? '';
  const ch = toHex(challenge);
  if (nt.length > 24) {
    // NetNTLMv2: NtChallengeResponse = NTProofStr(16) + blob.
    const proof = toHex(nt.subarray(0, 16));
    const blob = toHex(nt.subarray(16));
    return {
      kind: 'NetNTLMv2',
      mode: 5600,
      user,
      domain,
      line: `${user}::${domain}:${ch}:${proof}:${blob}`,
      stream,
      server,
      client,
    };
  }
  if (nt.length === 24) {
    // NetNTLMv1: user::domain:LMresp:NTresp:serverchallenge.
    const lm = m.lm && m.lm.length === 24 ? toHex(m.lm) : toHex(nt);
    return {
      kind: 'NetNTLMv1',
      mode: 5500,
      user,
      domain,
      line: `${user}::${domain}:${lm}:${toHex(nt)}:${ch}`,
      stream,
      server,
      client,
    };
  }
  return null;
}
