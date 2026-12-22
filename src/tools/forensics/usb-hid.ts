import { defineTool, number, select } from '../../core/define';
import { ToolError } from '../../core/errors';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import { utf8Decode } from '../../lib/bytes';
import { looksLikeCapture, readCapture } from './_pcap-read';
import {
  decodeKeyboard,
  drawMouse,
  groupDevices,
  mouseMoves,
  reportsFromPackets,
  reportsFromText,
  USB_LINKS,
  type Layout,
  type MouseFormat,
  type Report,
} from './_usb-hid';

const T = toolT('usb-hid');

const MAX_REPORTS = 200_000;

export default defineTool({
  id: 'usb-hid',
  name: 'USB keyboard / mouse (HID) decoder',
  category: 'forensics',
  description:
    'A USB capture (usbmon or USBPcap .pcap / .pcapng) or tshark leftover data lines: rebuild what the keyboard typed and what the mouse drew.',
  tags: [
    'usb',
    'hid',
    'usb keyboard',
    'clavier usb',
    'usb mouse',
    'souris usb',
    'keystrokes',
    'frappes clavier',
    'leftover capture data',
    'usb.capdata',
    'usbhid.data',
    'usbmon',
    'usbpcap',
    'keylogger',
    'azerty',
    'pcap',
  ],
  input: 'bytes',
  placeholder:
    'Drop a USB .pcap / .pcapng, or paste one HID report per line in hex (tshark -e usb.capdata output).',
  options: {
    layout: select(
      'Keyboard layout',
      [
        { value: 'us', label: 'US QWERTY' },
        { value: 'fr', label: 'French AZERTY' },
      ],
      'us',
      {
        hint: 'The report carries key positions, not letters: pick the layout of the keyboard that typed.',
      },
    ),
    device: select(
      'Device',
      [
        { value: 'auto', label: 'Auto' },
        { value: 'keyboard', label: 'Keyboard' },
        { value: 'mouse', label: 'Mouse' },
      ],
      'auto',
    ),
    mouse: select(
      'Mouse report layout',
      [
        { value: 'auto', label: 'Auto (read from the bytes)' },
        { value: 'b8', label: 'buttons, X 8-bit, Y 8-bit' },
        { value: 'id-b8', label: 'report ID, buttons, X 8-bit, Y 8-bit' },
        { value: 'b16', label: 'buttons, X 16-bit, Y 16-bit' },
        { value: 'b-pad-16', label: 'buttons, 0, X 16-bit, Y 16-bit' },
        { value: 'id-b16', label: 'report ID, buttons, X 16-bit, Y 16-bit' },
      ],
      'auto',
    ),
    button: number('Drawing button', 1, {
      min: 1,
      max: 3,
      hint: 'Mouse button that draws: 1 left, 2 right, 3 middle.',
    }),
  },
  examples: [
    {
      label: 'Keyboard capture (usbmon)',
      input: { sample: 'usb-keyboard.pcap' },
      expect: 'ftf_usb{k3yb0ard_typed}',
    },
    {
      label: 'Same keys, French AZERTY',
      input: { sample: 'usb-keyboard-azerty.pcap' },
      options: { layout: 'fr' },
      expect: 'ftf_azerty_ok',
    },
    {
      label: 'Mouse drawing (USBPcap)',
      input: { sample: 'usb-mouse.pcap' },
      expect: 'Mouse',
    },
    {
      label: 'Leftover data lines',
      input:
        '00:00:09:00:00:00:00:00\n00:00:00:00:00:00:00:00\n00:00:17:00:00:00:00:00\n00:00:00:00:00:00:00:00\n00:00:09:00:00:00:00:00\n00:00:00:00:00:00:00:00',
      expect: 'ftf',
    },
  ],
  detect({ bytes }) {
    if (!looksLikeCapture(bytes)) return null;
    try {
      const cap = readCapture(bytes);
      if (cap.linkTypes.some((l) => USB_LINKS.has(l)))
        return { score: 0.97, reason: T('detect.usb') };
    } catch {
      return null;
    }
    return null;
  },
  run({ bytes }, { layout, device, mouse, button }) {
    if (!bytes.length) throw new ToolError(T('error.empty'));
    const out: Output[] = [];
    let reports: Report[];
    if (looksLikeCapture(bytes)) {
      const cap = readCapture(bytes);
      if (!cap.linkTypes.some((l) => USB_LINKS.has(l)))
        throw new ToolError(T('error.notUsb', { links: cap.linkTypes.join(', ') }));
      reports = reportsFromPackets(cap.packets);
    } else {
      const parsed = reportsFromText(utf8Decode(bytes));
      reports = parsed.reports;
      if (parsed.bad)
        out.push({ type: 'note', level: 'warn', text: T('note.badLines', { n: parsed.bad }) });
    }
    if (!reports.length) throw new ToolError(T('error.noReports'));
    if (reports.length > MAX_REPORTS) throw new ToolError(T('error.tooMany', { max: MAX_REPORTS }));
    const devices = groupDevices(reports, device as 'auto' | 'keyboard' | 'mouse');
    out.push({
      type: 'table',
      label: T('label.devices'),
      columns: [T('col.source'), T('col.kind'), T('col.reports'), T('col.length')],
      rows: devices.map((d) => [
        d.source,
        T(`kind.${d.kind}`),
        d.reports.length,
        d.reports[0]!.data.length,
      ]),
    });
    const btn = 1 << (Math.min(3, Math.max(1, Math.trunc(button) || 1)) - 1);
    for (const d of devices) {
      const where = `${T(`kind.${d.kind}`)} ${d.source}`;
      if (d.kind === 'keyboard') {
        const typed = decodeKeyboard(d.reports, d.offset, layout as Layout);
        out.push({
          type: 'note',
          level: typed.presses ? 'success' : 'info',
          text: T('note.keyboard', { where, presses: typed.presses }),
        });
        out.push({ type: 'text', label: T('label.typed', { where }), value: typed.text });
        out.push({ type: 'text', label: T('label.raw', { where }), value: typed.raw });
      } else if (d.kind === 'mouse') {
        const { moves, format } = mouseMoves(d.reports, mouse as MouseFormat);
        const drawing = drawMouse(moves, btn);
        if (!drawing) continue;
        out.push({
          type: 'note',
          level: 'success',
          text: T('note.mouse', { where, moves: moves.length, clicks: drawing.clicks, format }),
        });
        out.push({
          type: 'image',
          label: T('label.drawn', { where }),
          image: drawing.pressed,
          filename: 'mouse-drawn.png',
        });
        out.push({
          type: 'image',
          label: T('label.path', { where }),
          image: drawing.all,
          filename: 'mouse-path.png',
        });
      } else {
        out.push({ type: 'note', level: 'info', text: T('note.other', { where }) });
      }
    }
    return out;
  },
});
