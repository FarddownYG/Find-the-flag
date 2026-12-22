import { describe, expect, it } from 'vitest';
import { utf8Encode } from '../lib/bytes';
import { TOOLS } from './registry';

/** What the home page suggests for a pasted text, best first (ids with their scores). */
function rank(text: string, bytes = utf8Encode(text)) {
  return TOOLS.flatMap((tool) => {
    const d = tool.detect?.({ text, bytes });
    return d ? [{ id: tool.id, score: d.score, options: d.options }] : [];
  }).sort((a, b) => b.score - a.score);
}
const ids = (text: string) => rank(text).map((r) => r.id);

describe('suggestions on the home page', () => {
  it('does not suggest Base64 for words, letter numbers, UUIDs or ciphertext', () => {
    for (const text of [
      'milk\neggs\nbread\nwashing-up liquid',
      'hotel echo lima lima oscar whiskey oscar romeo',
      '20-8-5 6-12-1-7 9-19 8-5-18-5',
      '123e4567-e89b-12d3-a456-426614174000',
    ]) {
      expect(ids(text), text).not.toContain('base64');
    }
    // One case only: possible, but below the hash and hex tools.
    expect(rank('0571749e2ac330a7455809c6b0e7af90')[0]!.id).toBe('hash-identify');
    expect(rank('0571749e2ac330a7455809c6b0e7af90').find((r) => r.id === 'base64')!.score).toBe(
      0.3,
    );
    // Wrapped Base64 is still Base64.
    expect(ids('ZmxhZ3t3cmFwcGVk\r\nX2xpbmVzX29mX2I2\r\nNH0=')[0]).toBe('base64');
  });

  it('sends a certificate to the certificate tool, not to quoted-printable', () => {
    const pem =
      '-----BEGIN CERTIFICATE-----\nMIIBqTCCAVOgAwIBAgIUa4kJenzmD9ZSIfYf92HLjOwdsBAwDQYJKoZIhvcNAQE=\n-----END CERTIFICATE-----\n';
    expect(ids(pem)[0]).toBe('cert-inspect');
    expect(ids(pem)).not.toContain('quoted-printable');
    expect(ids('A real soft line break =\nends this line of quoted-printable mail.')).toContain(
      'quoted-printable',
    );
  });

  it('recognises a textbook RSA exercise, not any three variables', () => {
    expect(ids('n = 3233\ne = 17\nc = 2790')[0]).toBe('rsa');
    expect(ids('n = 10\nfor i in range(n): print(i)')).not.toContain('rsa');
  });

  it('does not take a UTF-16 text file for an MP3', () => {
    // 'hello world'.encode('utf-16') in Python
    const bytes = Uint8Array.from([
      0xff,
      0xfe,
      ...[...'hello world'].flatMap((c) => [c.charCodeAt(0), 0]),
    ]);
    const found = TOOLS.filter((t) => t.detect?.({ text: null, bytes })).map((t) => t.id);
    expect(found).not.toContain('audio-stego');
  });

  it('sends a shadow line to its cracker', () => {
    // openssl passwd -6 -salt qwerty12 toor
    expect(
      ids('root:$6$qwerty12$Yd6tDMSCy1Wh7NgiFMbGZlFPlS5lTc5ZbXKBPp6nMJ0:19000:0:99999:7:::')[0],
    ).toBe('shadow-crack');
  });

  it('knows a flag under a Caesar shift and presets the key', () => {
    expect(rank('qwlr{dstqe_mj_pwpgpy}')[0]).toMatchObject({
      id: 'caesar',
      options: { mode: 'shift', shift: 15 },
    });
    expect(ids('flag{plain}')).not.toContain('caesar');
  });

  it('offers the listening tools for a WAV', () => {
    const wav = Uint8Array.from([...utf8Encode('RIFF'), 36, 0, 0, 0, ...utf8Encode('WAVEfmt ')]);
    const found = TOOLS.filter((t) => t.detect?.({ text: null, bytes: wav })).map((t) => t.id);
    expect(found).toEqual(expect.arrayContaining(['spectrogram', 'dtmf', 'morse-audio']));
  });
});
