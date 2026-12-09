import { pbkdf2Sync, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { utf8Encode } from '../../lib/bytes';
import { WPA_FIXTURE as F } from './_wpa-fixtures';
import tool from './wpa-handshake';

// Bench: the samples are built by scripts/gen-samples-wpa.mjs from a known passphrase. Here we
// re-derive the PTK and the MIC independently (Node crypto, the hashcat/802.11i way) and check the
// MIC inside the extracted hc22000 line equals it: proof the line is a real, crackable hash.

const sample = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../public/samples/${name}`, import.meta.url)));
const run = (bytes: Uint8Array): Promise<Output[]> =>
  Promise.resolve().then(() => tool.run({ bytes }, {}));
const hc = (out: Output[]) => {
  const t = out.find((o) => o.type === 'text');
  if (!t || t.type !== 'text') throw new Error('no hc22000 text');
  return t.value.trim().split('\n');
};
const hb = (h: string) => Buffer.from(h, 'hex');

function prf512(key: Buffer, label: string, data: Buffer): Buffer {
  const out: Buffer[] = [];
  for (let i = 0; i < 4; i++)
    out.push(
      createHmac('sha1', key)
        .update(Buffer.concat([Buffer.from(label + '\0'), data, Buffer.from([i])]))
        .digest(),
    );
  return Buffer.concat(out).subarray(0, 64);
}
function micFor(passphrase: string, eapolFrameHex: string): string {
  const pmk = pbkdf2Sync(passphrase, F.ssid, 4096, 32, 'sha1');
  const [ap, sta, an, sn] = [hb(F.ap), hb(F.sta), hb(F.anonce), hb(F.snonce)];
  const lo = (a: Buffer, b: Buffer) => (Buffer.compare(a, b) <= 0 ? a : b);
  const hi = (a: Buffer, b: Buffer) => (Buffer.compare(a, b) <= 0 ? b : a);
  const ptk = prf512(
    pmk,
    'Pairwise key expansion',
    Buffer.concat([lo(ap, sta), hi(ap, sta), lo(an, sn), hi(an, sn)]),
  );
  const frame = hb(eapolFrameHex);
  frame.fill(0, 4 + 77, 4 + 93); // zero the MIC field, as the hash is defined
  return createHmac('sha1', ptk.subarray(0, 16))
    .update(frame)
    .digest()
    .subarray(0, 16)
    .toString('hex');
}

describe('WPA 4-way handshake', () => {
  it('extracts a WPA*02 line whose MIC matches one derived from the real passphrase', async () => {
    const lines = hc(await run(sample('wpa-handshake.pcap')));
    const eapol = lines.find((l) => l.startsWith('WPA*02*'))!;
    const f = eapol.split('*');
    // WPA*02*MIC*AP*STA*ESSID*ANONCE*EAPOL*PAIR
    expect(f[2]).toBe(F.micM2);
    expect(f[3]).toBe(F.ap);
    expect(f[4]).toBe(F.sta);
    expect(Buffer.from(f[5]!, 'hex').toString('latin1')).toBe(F.ssid);
    expect(f[6]).toBe(F.anonce);
    expect(f[8]).toBe('00'); // M1 + M2 pair
    // The real passphrase reproduces the stored MIC; a wrong one does not.
    expect(micFor(F.passphrase, f[7]!)).toBe(f[2]);
    expect(micFor('wrongpass', f[7]!)).not.toBe(f[2]);
  });

  it('shows the four messages seen and the ESSID', async () => {
    const out = await run(sample('wpa-handshake.pcap'));
    const net = out.find((o) => o.type === 'table' && o.label === 'Networks seen (BSSID → ESSID)');
    expect(net?.type === 'table' && net.rows[0]).toEqual([
      F.ap.replace(/(..)(?=.)/g, '$1:'),
      F.ssid,
    ]);
    const msgs = out.find(
      (o) => o.type === 'table' && o.label === 'Handshake messages per AP / station',
    );
    expect(msgs?.type === 'table' && msgs.rows[0]![2]).toBe('M1 M2 M3 M4');
  });

  it('extracts the PMKID (message 1) as a WPA*01 line', async () => {
    const lines = hc(await run(sample('wpa-pmkid.pcap')));
    const pmkid = lines.find((l) => l.startsWith('WPA*01*'))!.split('*');
    expect(pmkid[2]).toBe(F.pmkid);
    expect(pmkid[3]).toBe(F.ap);
    expect(pmkid[4]).toBe(F.sta);
  });

  it('errors on a non-capture and on an Ethernet capture', async () => {
    await expect(run(utf8Encode('not a pcap'))).rejects.toThrow(ToolError);
    await expect(run(sample('forensics-http.pcap'))).rejects.toThrow('not a Wi-Fi capture');
  });

  it('detects a handshake capture on the home page', () => {
    expect(
      tool.detect!({ text: null, bytes: sample('wpa-handshake.pcap') })?.score,
    ).toBeGreaterThan(0.9);
    expect(tool.detect!({ text: null, bytes: sample('forensics-http.pcap') })).toBeNull();
  });
});
