import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { utf8Encode } from '../../lib/bytes';
import { md4 } from 'hash-wasm';
import { NTLM_FIXTURE as F } from './_ntlm-fixtures';
import tool from './ntlm-hashes';

// Bench: ntlm-smb.pcap is built by scripts/gen-samples-ntlm.mjs from a known password. Here we
// re-derive the NTProofStr independently (MD4 of the password → HMAC-MD5 chain, the NetNTLMv2 way)
// and check the NTProofStr inside the extracted hashcat 5600 line equals it: the line is crackable.

const sample = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../public/samples/${name}`, import.meta.url)));
const run = (bytes: Uint8Array): Promise<Output[]> =>
  Promise.resolve().then(() => tool.run({ bytes }, {}));
const text = (out: Output[]) => {
  const t = out.find((o) => o.type === 'text');
  if (!t || t.type !== 'text') throw new Error('no line');
  return t.value.trim();
};
const u16le = (s: string) => Buffer.from(s, 'utf16le');

async function ntProof(password: string, line: string): Promise<string> {
  const [user, , domain, challenge, , blob] = line.split(':') as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const ntHash = Buffer.from(await md4(u16le(password)), 'hex');
  const ntlmv2 = createHmac('md5', ntHash)
    .update(u16le(user.toUpperCase() + domain))
    .digest();
  return createHmac('md5', ntlmv2)
    .update(Buffer.concat([Buffer.from(challenge, 'hex'), Buffer.from(blob, 'hex')]))
    .digest()
    .toString('hex');
}

describe('NetNTLMv2 over SMB', () => {
  it('extracts user, domain, challenge and NTProofStr into a hashcat 5600 line', async () => {
    const line = text(await run(sample('ntlm-smb.pcap')));
    const f = line.split(':');
    expect(f[0]).toBe(F.user);
    expect(f[2]).toBe(F.domain);
    expect(f[3]).toBe(F.challenge);
    expect(f[4]).toBe(F.ntProof);
    expect(f[5]).toBe(F.blob);
  });

  it('the real password reproduces the NTProofStr, a wrong one does not', async () => {
    const line = text(await run(sample('ntlm-smb.pcap')));
    expect(await ntProof(F.password, line)).toBe(line.split(':')[4]);
    expect(await ntProof('wrongpass', line)).not.toBe(line.split(':')[4]);
  });

  it('errors on garbage and on a capture without NTLM', async () => {
    await expect(run(utf8Encode('xx'))).rejects.toThrow(ToolError);
    const out = await run(sample('forensics-http.pcap'));
    expect(out.some((o) => o.type === 'note' && o.text.includes('No'))).toBe(false);
    // no NTLM in that capture: a warn summary, no credential table
    expect(out.find((o) => o.type === 'table')).toBeUndefined();
  });

  it('is offered on the home page for an NTLM capture only', () => {
    expect(tool.detect!({ text: null, bytes: sample('ntlm-smb.pcap') })?.score).toBeGreaterThan(
      0.9,
    );
    expect(tool.detect!({ text: null, bytes: sample('forensics-http.pcap') })).toBeNull();
  });
});
