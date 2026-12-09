// Sample USB captures for the USB HID decoder. Deterministic, home-made, no dependencies.
//   usb-keyboard.pcap         usbmon (link 220): a US keyboard types ftf_usb{k3yb0ard_typxd}, then
//                             Backspace x2 and "ed}" -> on screen: ftf_usb{k3yb0ard_typed}
//   usb-keyboard-azerty.pcap  usbmon (link 220): a French AZERTY keyboard types ftf_azerty_ok
//   usb-mouse.pcap            USBPcap (link 249): a mouse moves, then draws a 200 x 100 rectangle
//                             with the left button held
// Run: node scripts/gen-samples-usb.mjs
import { writeFileSync } from 'node:fs';

const le16 = (n) => [n & 0xff, (n >> 8) & 0xff];
const le32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const le64 = (n) => [...le32(n), 0, 0, 0, 0];

function pcap(link, packets) {
  const head = [
    ...le32(0xa1b2c3d4),
    2,
    0,
    4,
    0,
    ...le32(0),
    ...le32(0),
    ...le32(65535),
    ...le32(link),
  ];
  const recs = packets.flatMap((p, i) => [
    ...le32(1700000000 + i),
    ...le32(0),
    ...le32(p.length),
    ...le32(p.length),
    ...p,
  ]);
  return Buffer.from([...head, ...recs]);
}

/** usbmon mmapped header (64 bytes): completion of an interrupt IN transfer on bus 1, device 3. */
function usbmon(data, i) {
  const h = [
    ...le64(0x1000 + i),
    0x43,
    1,
    0x81,
    3,
    ...le16(1),
    0x2d,
    0,
    ...le64(1700000000 + i),
    ...le32(0),
    ...le32(0),
    ...le32(data.length),
    ...le32(data.length),
  ];
  while (h.length < 64) h.push(0);
  return [...h, ...data];
}

/** USBPcap header (27 bytes): device -> host, interrupt transfer, bus 1, device 2, endpoint 0x81. */
function usbpcap(data, i) {
  return [
    ...le16(27),
    ...le64(0x2000 + i),
    ...le32(0),
    ...le16(9),
    1,
    ...le16(1),
    ...le16(2),
    0x81,
    1,
    ...le32(data.length),
    ...data,
  ];
}

// US QWERTY: char -> [usage, shift]
const US = {};
'abcdefghijklmnopqrstuvwxyz'.split('').forEach((c, i) => {
  US[c] = [4 + i, false];
  US[c.toUpperCase()] = [4 + i, true];
});
'1234567890'.split('').forEach((c, i) => (US[c] = [0x1e + i, false]));
Object.assign(US, {
  _: [0x2d, true],
  '-': [0x2d, false],
  '{': [0x2f, true],
  '}': [0x30, true],
  ' ': [0x2c, false],
});

// French AZERTY: char -> [usage of the key position, shift]
const FR = {
  a: [0x14, false],
  z: [0x1a, false],
  q: [0x04, false],
  w: [0x1d, false],
  _: [0x25, false],
};
'bcdefghijklnoprstuvxy'.split('').forEach((c) => (FR[c] = [4 + c.charCodeAt(0) - 97, false]));

function keyReports(keys) {
  const out = [];
  for (const k of keys) {
    out.push([k[1] ? 0x02 : 0, 0, k[0], 0, 0, 0, 0, 0]);
    out.push([0, 0, 0, 0, 0, 0, 0, 0]);
  }
  return out;
}
const typed = (map, s) => s.split('').map((c) => map[c]);
const BKSP = [0x2a, false];

const kb = keyReports([...typed(US, 'ftf_usb{k3yb0ard_typxd'), BKSP, BKSP, ...typed(US, 'ed}')]);
writeFileSync(
  new URL('../public/samples/usb-keyboard.pcap', import.meta.url),
  pcap(220, kb.map(usbmon)),
);

const az = keyReports(typed(FR, 'ftf_azerty_ok'));
writeFileSync(
  new URL('../public/samples/usb-keyboard-azerty.pcap', import.meta.url),
  pcap(220, az.map(usbmon)),
);

// Mouse: 4-byte boot reports [buttons, dx, dy, wheel], steps of 10.
const m = [];
const step = (b, dx, dy, n) => {
  for (let i = 0; i < n; i++) m.push([b, dx & 0xff, dy & 0xff, 0]);
};
step(0, 5, 5, 6); // wander, no button
step(1, 10, 0, 20); // top edge, 200 px
step(1, 0, 10, 10); // right edge, 100 px
step(1, -10, 0, 20); // bottom edge
step(1, 0, -10, 10); // left edge
step(0, 7, 3, 4);
writeFileSync(
  new URL('../public/samples/usb-mouse.pcap', import.meta.url),
  pcap(249, m.map(usbpcap)),
);
console.log('keyboard', kb.length, 'azerty', az.length, 'mouse', m.length);
