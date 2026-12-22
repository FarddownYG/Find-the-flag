import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { utf8Encode } from '../../lib/bytes';
import { decodeKeyboard, keyChar, type Report } from './_usb-hid';
import tool from './usb-hid';

// The samples come from scripts/gen-samples-usb.mjs, which writes the reports with its own key maps.

const sample = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../public/samples/${name}`, import.meta.url)));
type Opts = Partial<{
  layout: 'us' | 'fr';
  device: 'auto' | 'keyboard' | 'mouse';
  mouse: 'auto' | 'b8' | 'id-b8' | 'b16' | 'b-pad-16' | 'id-b16';
  button: number;
}>;
const run = async (bytes: Uint8Array, o: Opts = {}): Promise<Output[]> =>
  tool.run({ bytes }, { layout: 'us', device: 'auto', mouse: 'auto', button: 1, ...o });
const textOut = (out: Output[], start: string) => {
  const t = out.find((x) => x.type === 'text' && x.label?.startsWith(start));
  if (!t || t.type !== 'text') throw new Error(`no ${start}`);
  return t.value;
};

describe('keyboard', () => {
  it('usbmon capture: typed text with Backspace applied, raw keys kept', async () => {
    const out = await run(sample('usb-keyboard.pcap'));
    expect(textOut(out, 'Typed text')).toBe('ftf_usb{k3yb0ard_typed}');
    expect(textOut(out, 'Raw keys')).toBe('ftf_usb{k3yb0ard_typxd<BKSP><BKSP>ed}');
  });

  it('French AZERTY: the same key positions read with the right layout', async () => {
    const fr = await run(sample('usb-keyboard-azerty.pcap'), { layout: 'fr' });
    expect(textOut(fr, 'Typed text')).toBe('ftf_azerty_ok');
    const us = await run(sample('usb-keyboard-azerty.pcap'));
    expect(textOut(us, 'Typed text')).toBe('ftf8qwerty8ok');
  });

  it('leftover data lines (tshark), shift, caps lock, arrows and a held key', async () => {
    const lines = [
      '02:00:09:00:00:00:00:00', // F
      '00:00:00:00:00:00:00:00',
      '00:00:39:00:00:00:00:00', // caps on
      '00:00:17:00:00:00:00:00', // T
      '00:00:17:00:00:00:00:00', // held: not repeated
      '00:00:00:00:00:00:00:00',
      '00:00:39:00:00:00:00:00', // caps off
      '00:00:09:00:00:00:00:00', // f
      '00:00:50:00:00:00:00:00', // left
      '00:00:2d:00:00:00:00:00', // - inserted before f
      '00:00:00:00:00:00:00:00',
    ].join('\n');
    const out = await run(utf8Encode(lines));
    expect(textOut(out, 'Typed text')).toBe('FT-f');
    expect(textOut(out, 'Raw keys')).toBe('F<CAPSLOCK>T<CAPSLOCK>f<LEFT>-');
  });

  it('Ctrl shortcuts are tags, not text', () => {
    const r = (d: number[]): Report => ({ no: 1, source: 's', data: Uint8Array.from(d) });
    const t = decodeKeyboard(
      [r([1, 0, 6, 0, 0, 0, 0, 0]), r([0, 0, 0, 0, 0, 0, 0, 0]), r([0, 0, 4, 0, 0, 0, 0, 0])],
      0,
      'us',
    );
    expect(t.text).toBe('a');
    expect(t.raw).toBe('<CTRL+C>a');
  });

  it('AZERTY AltGr and digits row', () => {
    expect(keyChar(0x27, 0x40, false, 'fr')).toBe('@');
    expect(keyChar(0x1f, 0, false, 'fr')).toBe('é');
    expect(keyChar(0x1f, 0x02, false, 'fr')).toBe('2');
    expect(keyChar(0x33, 0, false, 'fr')).toBe('m');
    expect(keyChar(0x10, 0, false, 'fr')).toBe(',');
  });
});

describe('mouse', () => {
  it('USBPcap capture: the left-button strokes draw the rectangle', async () => {
    const out = await run(sample('usb-mouse.pcap'));
    const imgs = out.filter((o) => o.type === 'image');
    expect(imgs).toHaveLength(2);
    const drawn = imgs[0]!;
    if (drawn.type !== 'image') throw new Error();
    const { width, height, data } = drawn.image;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4] === 0) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
    // 200 x 100 rectangle (+1 px pen width); the wandering before it is not drawn.
    expect(maxX - minX).toBe(201);
    expect(maxY - minY).toBe(101);
    // The centre of the rectangle stays white.
    const cx = Math.round((minX + maxX) / 2);
    const cy = Math.round((minY + maxY) / 2);
    expect(data[(cy * width + cx) * 4]).toBe(255);
    const note = out.find((o) => o.type === 'note' && o.text.includes('clicks'));
    expect(note).toMatchObject({ level: 'success' });
    expect(note?.type === 'note' && note.text).toContain('1 clicks');
  });
});

describe('input', () => {
  it('a non-USB capture or garbage gives a clear error', async () => {
    const eth = sample('forensics-http.pcap');
    await expect(run(eth)).rejects.toThrow(ToolError);
    await expect(run(eth)).rejects.toThrow('not a USB capture');
    await expect(run(utf8Encode('hello world'))).rejects.toThrow(ToolError);
    await expect(run(new Uint8Array())).rejects.toThrow(ToolError);
  });

  it('detects USB captures (and not Ethernet ones) on the home page', () => {
    const usb = sample('usb-keyboard.pcap');
    expect(tool.detect!({ text: null, bytes: usb })?.score).toBeGreaterThan(0.95);
    expect(tool.detect!({ text: null, bytes: sample('forensics-http.pcap') })).toBeNull();
  });
});
