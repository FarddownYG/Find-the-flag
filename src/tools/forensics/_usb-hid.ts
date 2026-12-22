/**
 * USB HID from captures: keyboard reports -> typed text, mouse reports -> the drawn path.
 * Sources: usbmon captures (Linux, link types 189 and 220), USBPcap (Windows, link type 249), or
 * the "leftover capture data" / usbhid.data hex lines that tshark prints (one report per line).
 * Pure: no DOM, no I/O.
 */
import type { RgbaImage } from '../../core/types';
import type { RawPacket } from './_pcap-read';

export const USB_LINKS = new Set([189, 220, 249]);

export interface Report {
  /** Packet number (1-based) or line number for text input. */
  no: number;
  /** "bus.device.endpoint" (or "lines" for text input). */
  source: string;
  data: Uint8Array;
}

const le16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const le32 = (b: Uint8Array, o: number) =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/**
 * Interrupt IN transfers that carry data (device -> host completions): the HID reports.
 * usbmon header: type at 8 ('C' = completion), transfer type at 9 (1 = interrupt), endpoint at 10
 * (bit 7 = IN), device at 11, bus at 12, data length at 36; data after 48 (link 189) or 64 (220).
 * USBPcap header: length at 0, info at 16 (bit 0 = device -> host), bus at 17, device at 19,
 * endpoint at 21, transfer type at 22 (1 = interrupt), data length at 23.
 */
export function reportsFromPackets(packets: RawPacket[]): Report[] {
  const out: Report[] = [];
  for (const p of packets) {
    const b = p.data;
    if (p.link === 189 || p.link === 220) {
      const hl = p.link === 189 ? 48 : 64;
      if (b.length <= hl) continue;
      if (b[8] !== 0x43 || b[9] !== 1 || !(b[10]! & 0x80)) continue;
      const len = Math.min(le32(b, 36), b.length - hl);
      if (len <= 0) continue;
      out.push({
        no: p.no,
        source: `${le16(b, 12)}.${b[11]}.${b[10]! & 0x7f}`,
        data: b.slice(hl, hl + len),
      });
    } else if (p.link === 249) {
      if (b.length < 27) continue;
      const hl = le16(b, 0);
      if (hl < 27 || hl >= b.length) continue;
      if (!(b[16]! & 1) || b[22] !== 1 || !(b[21]! & 0x80)) continue;
      const len = Math.min(le32(b, 23), b.length - hl);
      if (len <= 0) continue;
      out.push({
        no: p.no,
        source: `${le16(b, 17)}.${le16(b, 19)}.${b[21]! & 0x7f}`,
        data: b.slice(hl, hl + len),
      });
    }
  }
  return out;
}

/** One report per line, in hex ("00:00:04:00:00:00:00:00", "0000040000000000"). */
export function reportsFromText(text: string): { reports: Report[]; bad: number } {
  const reports: Report[] = [];
  let bad = 0;
  text.split(/\r?\n/).forEach((line, i) => {
    const clean = line
      .trim()
      .replace(/^0x/i, '')
      .replace(/[\s:,-]/g, '');
    if (!clean) return;
    if (!/^(?:[0-9a-f]{2})+$/i.test(clean)) {
      bad++;
      return;
    }
    const data = new Uint8Array(clean.length / 2);
    for (let j = 0; j < data.length; j++) data[j] = parseInt(clean.substr(j * 2, 2), 16);
    reports.push({ no: i + 1, source: 'lines', data });
  });
  return { reports, bad };
}

// ---------- classification ----------

export type DeviceKind = 'keyboard' | 'mouse' | 'other';

/** Keyboard boot report: modifiers, reserved 0, six key codes (optionally after a report ID). */
function keyboardOffset(rs: Report[]): number | null {
  for (const off of [0, 1]) {
    const ok = rs.filter((r) => {
      const d = r.data;
      if (d.length < off + 8) return false;
      if (d[off + 1] !== 0) return false;
      for (let i = off + 2; i < off + 8; i++) if (d[i]! > 0xe7) return false;
      return true;
    });
    if (ok.length >= Math.max(1, rs.length * 0.9) && rs.some((r) => r.data[off + 2]! >= 4))
      return off;
  }
  return null;
}

export interface Device {
  source: string;
  kind: DeviceKind;
  reports: Report[];
  /** Offset of the modifier byte (keyboard) or of the buttons byte (mouse). */
  offset: number;
}

export function groupDevices(reports: Report[], force: 'auto' | 'keyboard' | 'mouse'): Device[] {
  const by = new Map<string, Report[]>();
  for (const r of reports) {
    const key = `${r.source}#${r.data.length}`;
    if (!by.has(key)) by.set(key, []);
    by.get(key)!.push(r);
  }
  const out: Device[] = [];
  for (const rs of by.values()) {
    const source = rs[0]!.source;
    const kOff = keyboardOffset(rs);
    if (force === 'keyboard' || (force === 'auto' && kOff !== null)) {
      out.push({ source, kind: 'keyboard', reports: rs, offset: kOff ?? 0 });
      continue;
    }
    const len = rs[0]!.data.length;
    const buttonsLow = rs.every((r) => (r.data[0]! & 0xe0) === 0);
    if (force === 'mouse' || (len >= 3 && len <= 8 && buttonsLow)) {
      out.push({ source, kind: 'mouse', reports: rs, offset: 0 });
      continue;
    }
    out.push({ source, kind: 'other', reports: rs, offset: 0 });
  }
  return out;
}

// ---------- keyboard ----------

export type Layout = 'us' | 'fr';

/** [plain, shift] for US usage IDs 0x04..0x38 that are not letters. */
const US_KEYS: Record<number, [string, string]> = {
  0x1e: ['1', '!'],
  0x1f: ['2', '@'],
  0x20: ['3', '#'],
  0x21: ['4', '$'],
  0x22: ['5', '%'],
  0x23: ['6', '^'],
  0x24: ['7', '&'],
  0x25: ['8', '*'],
  0x26: ['9', '('],
  0x27: ['0', ')'],
  0x2c: [' ', ' '],
  0x2d: ['-', '_'],
  0x2e: ['=', '+'],
  0x2f: ['[', '{'],
  0x30: [']', '}'],
  0x31: ['\\', '|'],
  0x32: ['#', '~'],
  0x33: [';', ':'],
  0x34: ["'", '"'],
  0x35: ['`', '~'],
  0x36: [',', '<'],
  0x37: ['.', '>'],
  0x38: ['/', '?'],
  0x64: ['\\', '|'],
};

/** French AZERTY: [plain, shift, AltGr] by key position. */
const FR_KEYS: Record<number, [string, string, string?]> = {
  0x1e: ['&', '1'],
  0x1f: ['é', '2', '~'],
  0x20: ['"', '3', '#'],
  0x21: ["'", '4', '{'],
  0x22: ['(', '5', '['],
  0x23: ['-', '6', '|'],
  0x24: ['è', '7', '`'],
  0x25: ['_', '8', '\\'],
  0x26: ['ç', '9', '^'],
  0x27: ['à', '0', '@'],
  0x2c: [' ', ' '],
  0x2d: [')', '°', ']'],
  0x2e: ['=', '+', '}'],
  0x2f: ['^', '¨'],
  0x30: ['$', '£', '¤'],
  0x31: ['*', 'µ'],
  0x32: ['*', 'µ'],
  0x33: ['m', 'M'],
  0x34: ['ù', '%'],
  0x35: ['²', ''],
  0x10: [',', '?'],
  0x36: [';', '.'],
  0x37: [':', '/'],
  0x38: ['!', '§'],
  0x64: ['<', '>'],
};
const FR_LETTERS: Record<number, string> = { 0x04: 'q', 0x14: 'a', 0x1a: 'z', 0x1d: 'w' };

const KEYPAD: Record<number, string> = {
  0x54: '/',
  0x55: '*',
  0x56: '-',
  0x57: '+',
  0x59: '1',
  0x5a: '2',
  0x5b: '3',
  0x5c: '4',
  0x5d: '5',
  0x5e: '6',
  0x5f: '7',
  0x60: '8',
  0x61: '9',
  0x62: '0',
  0x63: '.',
};

const NAMED: Record<number, string> = {
  0x29: 'ESC',
  0x2b: 'TAB',
  0x39: 'CAPSLOCK',
  0x46: 'PRINTSCREEN',
  0x47: 'SCROLLLOCK',
  0x48: 'PAUSE',
  0x49: 'INSERT',
  0x4a: 'HOME',
  0x4b: 'PAGEUP',
  0x4c: 'DEL',
  0x4d: 'END',
  0x4e: 'PAGEDOWN',
  0x4f: 'RIGHT',
  0x50: 'LEFT',
  0x51: 'DOWN',
  0x52: 'UP',
  0x53: 'NUMLOCK',
};

/** The character a key gives, or null for a key that is not a character. */
export function keyChar(code: number, mod: number, caps: boolean, layout: Layout): string | null {
  const shift = (mod & 0x22) !== 0;
  const altGr = (mod & 0x40) !== 0;
  if (code >= 0x04 && code <= 0x1d) {
    let c = String.fromCharCode(0x61 + code - 0x04);
    if (layout === 'fr') {
      if (code === 0x10) {
        const k = FR_KEYS[0x10]!;
        return shift ? k[1] : k[0];
      }
      c = FR_LETTERS[code] ?? c;
    }
    if (altGr && layout === 'fr' && code === 0x08) return '€';
    return shift !== caps ? c.toUpperCase() : c;
  }
  if (code === 0x28 || code === 0x58) return '\n';
  if (KEYPAD[code]) return KEYPAD[code]!;
  if (layout === 'fr') {
    const k = FR_KEYS[code];
    if (!k) return null;
    if (altGr) return k[2] ?? null;
    if (code === 0x33) return shift !== caps ? 'M' : 'm';
    return shift ? k[1] : k[0];
  }
  const k = US_KEYS[code];
  if (!k) return null;
  return shift ? k[1] : k[0];
}

export interface Typed {
  /** What the screen shows: Backspace, Delete and the arrow keys applied. */
  text: string;
  /** Every key press as typed, special keys as <TAG>. */
  raw: string;
  presses: number;
}

const modTags = (mod: number): string[] => {
  const t: string[] = [];
  if (mod & 0x11) t.push('CTRL');
  if (mod & 0x04) t.push('ALT');
  if (mod & 0x88) t.push('GUI');
  return t;
};

/** Decode keyboard reports: only keys newly pressed since the previous report count. */
export function decodeKeyboard(reports: Report[], offset: number, layout: Layout): Typed {
  let prev = new Set<number>();
  let caps = false;
  const buf: string[] = [];
  let cursor = 0;
  let raw = '';
  let presses = 0;
  for (const r of reports) {
    const d = r.data;
    const mod = d[offset]!;
    const keys = Array.from(d.subarray(offset + 2, offset + 8)).filter((k) => k >= 4);
    if (d.subarray(offset + 2, offset + 8).includes(1)) continue; // phantom state (rollover)
    const now = new Set(keys);
    for (const k of keys) {
      if (prev.has(k)) continue;
      presses++;
      const tags = modTags(mod);
      if (k === 0x39) caps = !caps;
      const ch = tags.length ? null : keyChar(k, mod, caps, layout);
      if (ch !== null && ch !== '') {
        buf.splice(cursor, 0, ch);
        cursor++;
        raw += ch;
        continue;
      }
      if (k === 0x2a && !tags.length) {
        if (cursor > 0) {
          buf.splice(cursor - 1, 1);
          cursor--;
        }
        raw += '<BKSP>';
        continue;
      }
      if (k === 0x4c && !tags.length) buf.splice(cursor, 1);
      else if (k === 0x50 && !tags.length) cursor = Math.max(0, cursor - 1);
      else if (k === 0x4f && !tags.length) cursor = Math.min(buf.length, cursor + 1);
      else if (k === 0x4a && !tags.length) cursor = buf.lastIndexOf('\n', cursor - 1) + 1;
      else if (k === 0x4d && !tags.length) {
        const nl = buf.indexOf('\n', cursor);
        cursor = nl < 0 ? buf.length : nl;
      } else if (k === 0x2b && !tags.length) {
        buf.splice(cursor, 0, '\t');
        cursor++;
      }
      const name = NAMED[k] ?? (k >= 0x3a && k <= 0x45 ? `F${k - 0x39}` : null);
      const base = name ?? keyChar(k, 0, false, layout)?.toUpperCase() ?? `0x${k.toString(16)}`;
      raw += `<${[...tags, base].join('+')}>`;
    }
    prev = now;
  }
  return { text: buf.join(''), raw, presses };
}

// ---------- mouse ----------

export type MouseFormat = 'auto' | 'b8' | 'id-b8' | 'b16' | 'b-pad-16' | 'id-b16';

const s8 = (v: number) => (v << 24) >> 24;
const s16 = (b: Uint8Array, o: number) => (le16(b, o) << 16) >> 16;

interface Move {
  buttons: number;
  dx: number;
  dy: number;
}

function movesAs(rs: Report[], f: Exclude<MouseFormat, 'auto'>): Move[] | null {
  const need = { b8: 3, 'id-b8': 4, b16: 5, 'b-pad-16': 6, 'id-b16': 6 }[f];
  const out: Move[] = [];
  for (const r of rs) {
    const d = r.data;
    if (d.length < need) return null;
    if (f === 'b8') out.push({ buttons: d[0]!, dx: s8(d[1]!), dy: s8(d[2]!) });
    else if (f === 'id-b8') out.push({ buttons: d[1]!, dx: s8(d[2]!), dy: s8(d[3]!) });
    else if (f === 'b16') out.push({ buttons: d[0]!, dx: s16(d, 1), dy: s16(d, 3) });
    else out.push({ buttons: d[f === 'id-b16' ? 1 : 0]!, dx: s16(d, 2), dy: s16(d, 4) });
  }
  return out;
}

/** At least `share` of the reports pass. */
const most = (rs: Report[], share: number, ok: (d: Uint8Array) => boolean): boolean =>
  rs.filter((r) => ok(r.data)).length >= rs.length * share;

/**
 * Read the layout off the bytes. A 16-bit field with an everyday move has a high byte that only
 * repeats the sign of the low one (00 or ff); two 8-bit fields side by side do not look like that.
 * A report ID is the same non-zero byte everywhere, followed by a small button mask.
 */
function guessLayout(rs: Report[]): Exclude<MouseFormat, 'auto'> {
  const len = rs[0]!.data.length;
  const first = rs[0]!.data[0]!;
  const word = (o: number) =>
    most(rs, 0.85, (d) => d[o + 1] === (d[o]! & 0x80 ? 0xff : 0) || (d[o] === 0 && d[o + 1] === 0));
  const words = (x: number) => len >= x + 4 && word(x) && word(x + 2);
  const hasId =
    len >= 4 &&
    first !== 0 &&
    most(rs, 1, (d) => d[0] === first) &&
    most(rs, 0.95, (d) => d[1]! <= 7);
  if (hasId) return words(2) ? 'id-b16' : 'id-b8';
  if (words(2) && most(rs, 1, (d) => d[1] === 0)) return 'b-pad-16';
  return words(1) ? 'b16' : 'b8';
}

/** The moves of a mouse, with the layout asked for or the one the bytes show. */
export function mouseMoves(
  rs: Report[],
  format: MouseFormat,
): { moves: Move[]; format: Exclude<MouseFormat, 'auto'> } {
  const f = format === 'auto' ? (rs.length ? guessLayout(rs) : 'b8') : format;
  return { moves: movesAs(rs, f) ?? [], format: f };
}

export interface Drawing {
  /** Strokes drawn with the button held. */
  pressed: RgbaImage;
  /** Every movement (grey), button strokes on top (black). */
  all: RgbaImage;
  clicks: number;
  width: number;
  height: number;
}

const MAX_SIDE = 1000;
const PAD = 10;

export function drawMouse(moves: Move[], button: number): Drawing | null {
  if (!moves.length) return null;
  const pts: { x: number; y: number; down: boolean }[] = [];
  let x = 0;
  let y = 0;
  let clicks = 0;
  let wasDown = false;
  for (const m of moves) {
    x += m.dx;
    y += m.dy;
    const down = (m.buttons & button) !== 0;
    if (down && !wasDown) clicks++;
    wasDown = down;
    pts.push({ x, y, down });
  }
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const scale = Math.min(1, MAX_SIDE / Math.max(spanX, spanY));
  const w = Math.ceil(spanX * scale) + 2 * PAD + 1;
  const h = Math.ceil(spanY * scale) + 2 * PAD + 1;
  const mk = (): RgbaImage => {
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    return { width: w, height: h, data };
  };
  const pressed = mk();
  const all = mk();
  const px = (img: RgbaImage, X: number, Y: number, v: number) => {
    if (X < 0 || Y < 0 || X >= w || Y >= h) return;
    const i = (Y * w + X) * 4;
    if (img.data[i]! < v) return; // keep the darker
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
  };
  const line = (
    img: RgbaImage,
    a: { x: number; y: number },
    b: { x: number; y: number },
    v: number,
  ) => {
    const X0 = Math.round((a.x - minX) * scale) + PAD;
    const Y0 = Math.round((a.y - minY) * scale) + PAD;
    const X1 = Math.round((b.x - minX) * scale) + PAD;
    const Y1 = Math.round((b.y - minY) * scale) + PAD;
    const n = Math.max(Math.abs(X1 - X0), Math.abs(Y1 - Y0), 1);
    for (let i = 0; i <= n; i++) {
      const X = Math.round(X0 + ((X1 - X0) * i) / n);
      const Y = Math.round(Y0 + ((Y1 - Y0) * i) / n);
      px(img, X, Y, v);
      px(img, X + 1, Y, v);
      px(img, X, Y + 1, v);
    }
  };
  let prev = { x: 0, y: 0, down: false };
  for (const p of pts) {
    line(all, prev, p, 190);
    if (p.down && prev.down) {
      line(pressed, prev, p, 0);
      line(all, prev, p, 0);
    } else if (p.down) {
      px(
        pressed,
        Math.round((p.x - minX) * scale) + PAD,
        Math.round((p.y - minY) * scale) + PAD,
        0,
      );
    }
    prev = p;
  }
  return { pressed, all, clicks, width: w, height: h };
}
