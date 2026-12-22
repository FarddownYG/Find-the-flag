import { bool, defineTool } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { isValidUtf8, latin1Decode, printableRatio, toHex, utf8Decode } from '../../lib/bytes';
import { CHANNEL_LETTERS, scanQrPlanes } from './_qr-planes';
import { type QrHit, scanQr } from './_qr-scan';

const T = toolT('qr');

/** Control characters other than tab, newline and carriage return. */
function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0x7f) return true;
  }
  return false;
}

export default defineTool({
  id: 'qr',
  name: 'QR code reader',
  category: 'stego',
  description:
    'Decode QR codes in an image, even inverted, tiny, noisy or missing their quiet zone; shows text and raw bytes. Other barcodes (1D, Data Matrix, Aztec, PDF417): Barcode reader.',
  tags: [
    'qr',
    'qrcode',
    'barcode',
    'scan',
    'decode',
    'jsqr',
    'zxing',
    'mobile',
    'hidden qr',
    'qr caché',
    'caché',
    'lsb',
    'bit plane',
    'plan de bits',
    'decoy',
    'leurre',
  ],
  input: 'image',
  placeholder: 'Drop an image that contains a QR code',
  options: {
    planes: bool('Also look in the bit planes (hidden QR)', true, {
      hint: 'Scan each bit of each colour channel as a black and white picture: a QR code written into the least significant bits (e.g. blue bit 0) is invisible in the image but plain there.',
    }),
  },
  examples: [
    { label: 'Scan a QR code', input: { sample: 'stego-qr.png' }, expect: 'flag{qr_scanned}' },
    {
      label: 'Where it was found',
      input: { sample: 'stego-qr.png' },
      expect: 'Version: 1 (21x21 modules)',
    },
    {
      label: 'A QR hidden in blue bit 0, with a decoy in view',
      input: { sample: 'stego-qr-plane.png' },
      expect: 'FTF{qr_in_blue_lsb}',
    },
  ],
  run({ image }, { planes }) {
    if (!image.width || !image.height) throw new ToolError(T('error.noPixels'));
    const visible = scanQr(image);
    const tried = visible.tried;
    const hits: { hit: QrHit; plane?: { channel: number; bit: number } }[] = visible.hits.map(
      (hit) => ({ hit }),
    );
    const out: Output[] = [];
    const planeImages: Output[] = [];
    if (planes) {
      const known = new Set(hits.map((h) => h.hit.code.binaryData.join(',')));
      // Pure-noise planes (agreement ~0.5) are skipped; a big photo only gets its low bits.
      const big = image.width * image.height > 4_000_000;
      for (const p of scanQrPlanes(image, {
        minAgree: 0.52,
        ...(big ? { bits: [0, 1, 2] } : {}),
      })) {
        if (known.has(p.hit.code.binaryData.join(','))) continue;
        hits.push({ hit: p.hit, plane: { channel: p.channel, bit: p.bit } });
        planeImages.push({
          type: 'image',
          label: T('label.plane', { channel: CHANNEL_LETTERS[p.channel]!, bit: p.bit }),
          image: p.plane,
          filename: `qr-plane-${CHANNEL_LETTERS[p.channel]}${p.bit}.png`,
        });
      }
      if (visible.hits.length && hits.length > visible.hits.length) {
        out.unshift({ type: 'note', level: 'warn', text: T('note.decoy') });
      }
    }
    if (!hits.length) {
      return [
        {
          type: 'note',
          level: 'warn',
          text: T('note.none', { count: tried }),
        },
        { type: 'note', level: 'info', text: T('note.otherCodes') },
      ];
    }
    if (hits.length > 1) {
      out.push({ type: 'note', level: 'info', text: T('note.count', { count: hits.length }) });
    }
    hits.forEach(({ hit, plane }, i) => {
      const { code } = hit;
      const tag = hits.length > 1 ? ` ${i + 1}` : '';
      const bytes = Uint8Array.from(code.binaryData);
      // Text means valid UTF-8 without control characters (accents and CJK are fine).
      const isText = isValidUtf8(bytes) && !hasControlChars(utf8Decode(bytes));
      const modules = 17 + 4 * code.version;
      out.push({
        type: 'kv',
        label: T('label.code', { tag }),
        entries: [
          [T('kv.version'), T('value.version', { version: code.version, modules })],
          [
            T('kv.payload'),
            isText
              ? T('value.payloadText', { count: bytes.length })
              : T('value.payloadBinary', { count: bytes.length }),
          ],
          [
            T('kv.encoding'),
            [...new Set(code.chunks.map((c) => String(c.type)))].join(', ') || T('value.unknown'),
          ],
          [
            T('kv.readAfter'),
            plane
              ? T('value.inPlane', { channel: CHANNEL_LETTERS[plane.channel]!, bit: plane.bit })
              : hit.how,
          ],
          [
            T('kv.position'),
            T('value.position', { x: hit.centre.x, y: hit.centre.y, size: hit.size }),
          ],
        ],
      });
      if (isText) {
        out.push({ type: 'text', label: T('label.decoded', { tag }), value: utf8Decode(bytes) });
      } else {
        // Byte mode is ISO-8859-1 by default: many writers store "é" as one byte.
        const latin1 = latin1Decode(bytes);
        if (!/[^\t\n\r\x20-\x7e\xa0-\xff]/.test(latin1)) {
          out.push({ type: 'text', label: T('label.decoded', { tag }), value: latin1 });
        }
        out.push({
          type: 'note',
          level: 'info',
          text: T('note.binary', { hex: toHex(bytes.subarray(0, 16), ' ') }),
        });
        out.push({
          type: 'bytes',
          label: T('label.raw', { tag }),
          value: bytes,
          filename: `qr-data${tag.trim() ? `-${i + 1}` : ''}.bin`,
        });
        if (code.data && printableRatio(new TextEncoder().encode(code.data)) > 0.9) {
          out.push({ type: 'text', label: T('label.jsqr', { tag }), value: code.data });
        }
      }
    });
    out.push(...planeImages);
    return out;
  },
});
