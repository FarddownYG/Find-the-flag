/**
 * Covert channels in packet headers: per conversation, read one header field across packets
 * (IP ID, TTL, TOS, flow label, TCP sequence / window / urgent pointer / ports, ICMP id / seq,
 * frame length, time between packets) and try the usual encodings (one byte per packet, high or
 * low byte, 16/32-bit words, value − minimum, two values as bits). Every tested series is kept
 * with the reason it was dropped, so "nothing found" always lists what was checked.
 */
import { buildFlagRegex, findFlags } from '../../core/flags';
import { fmtIPv4, fmtIPv6 } from './_pcap-addr';
import { structure, type Frame } from './_frame-model';

export interface Series {
  flow: string;
  field: string;
  values: number[];
  /** Field width in bits. */
  bits: number;
}

export interface Candidate {
  flow: string;
  field: string;
  method: string;
  bytes: Uint8Array;
  text: string;
  printable: number;
  flag: string | null;
}

export interface Tested {
  flow: string;
  field: string;
  n: number;
  /** Locale key suffix: why nothing was read from it. */
  verdict: 'constant' | 'counter' | 'short' | 'noise' | 'found';
}

const u16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const u32 = (b: Uint8Array, o: number) =>
  ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;

const PAYLOAD_LENGTH = 'Payload length';
/** Ordinary traffic has printable lengths all the time: only a text made of word characters counts. */
const wordy = (s: string) => s.length >= 8 && /^[\w{}\-. ]+$/.test(s);

/** Header field series, grouped by (source, destination, protocol). */
export function collectSeries(frames: Frame[]): Series[] {
  const map = new Map<string, Map<string, { values: number[]; bits: number }>>();
  const put = (flow: string, field: string, v: number, bits: number) => {
    if (!map.has(flow)) map.set(flow, new Map());
    const m = map.get(flow)!;
    if (!m.has(field)) m.set(field, { values: [], bits });
    m.get(field)!.values.push(v);
  };
  const lastTime = new Map<string, number>();
  for (const f of frames) {
    const s = structure(f, 'absent');
    const l3 = s.l3;
    if (!l3 || l3.kind === 'arp') continue;
    const b = f.bytes;
    const v6 = l3.kind === 'ipv6';
    const src = v6 ? fmtIPv6(b, l3.off + 8) : fmtIPv4(b, l3.off + 12);
    const dst = v6 ? fmtIPv6(b, l3.off + 24) : fmtIPv4(b, l3.off + 16);
    const proto = s.l4 ? s.l4.kind.toUpperCase() : `IP/${l3.proto ?? '?'}`;
    const flow = `${src} → ${dst} ${proto}`;
    if (!v6) {
      put(flow, 'IPv4 Identification', u16(b, l3.off + 4), 16);
      put(flow, 'IPv4 TTL', b[l3.off + 8]!, 8);
      put(flow, 'IPv4 TOS / DSCP', b[l3.off + 1]!, 8);
      put(flow, 'IPv4 Flags (reserved, DF, MF)', b[l3.off + 6]! >> 5, 3);
    } else {
      put(flow, 'IPv6 Flow Label', ((b[l3.off + 1]! & 0xf) << 16) | u16(b, l3.off + 2), 20);
      put(flow, 'IPv6 Traffic Class', ((b[l3.off]! & 0xf) << 4) | (b[l3.off + 1]! >> 4), 8);
      put(flow, 'IPv6 Hop Limit', b[l3.off + 7]!, 8);
    }
    put(flow, 'Frame length', b.length, 16);
    const l4 = s.l4;
    if (l4 && l4.off + 8 <= b.length) {
      const o = l4.off;
      // The data alone: "ping -s 102" sends an "f" whatever the headers and the padding add.
      const header = l4.kind === 'tcp' ? (b[o + 12]! >> 4) * 4 : 8;
      put(flow, PAYLOAD_LENGTH, Math.max(0, l4.end - o - header), 16);
      if (l4.kind === 'tcp' && o + 20 <= b.length) {
        put(flow, 'TCP Source Port', u16(b, o), 16);
        put(flow, 'TCP Destination Port', u16(b, o + 2), 16);
        put(flow, 'TCP Sequence Number', u32(b, o + 4), 32);
        put(flow, 'TCP Acknowledgment Number', u32(b, o + 8), 32);
        put(flow, 'TCP Window', u16(b, o + 14), 16);
        put(flow, 'TCP Urgent Pointer', u16(b, o + 18), 16);
        put(flow, 'TCP Flags', b[o + 13]!, 8);
      } else if (l4.kind === 'udp') {
        put(flow, 'UDP Source Port', u16(b, o), 16);
        put(flow, 'UDP Destination Port', u16(b, o + 2), 16);
      } else if (l4.kind === 'icmp' || l4.kind === 'icmpv6') {
        put(flow, `${l4.kind.toUpperCase()} Identifier`, u16(b, o + 4), 16);
        put(flow, `${l4.kind.toUpperCase()} Sequence`, u16(b, o + 6), 16);
        put(flow, `${l4.kind.toUpperCase()} Code`, b[o + 1]!, 8);
      }
    }
    if (f.time !== undefined) {
      const prev = lastTime.get(flow);
      if (prev !== undefined)
        put(flow, 'Time since previous packet (ms)', Math.round((f.time - prev) * 1000), 32);
      lastTime.set(flow, f.time);
    }
  }
  const out: Series[] = [];
  for (const [flow, m] of map)
    for (const [field, { values, bits }] of m) out.push({ flow, field, values, bits });
  return out;
}

const printableRatio = (b: Uint8Array) => {
  if (!b.length) return 0;
  let n = 0;
  for (const c of b) if ((c >= 0x20 && c < 0x7f) || c === 10 || c === 13 || c === 9) n++;
  return n / b.length;
};
const latin = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

function bitsToBytes(bits: number[]): Uint8Array {
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j]!;
    out[i] = v;
  }
  return out;
}

/** Ways to read a series as bytes. */
function decodings(s: Series): { method: string; bytes: Uint8Array }[] {
  const v = s.values;
  const out: { method: string; bytes: Uint8Array }[] = [];
  const max = Math.max(...v);
  const min = Math.min(...v);
  const distinct = [...new Set(v)].sort((a, b) => a - b);
  if (max <= 0xff) out.push({ method: 'byte', bytes: Uint8Array.from(v) });
  else {
    out.push({ method: 'low byte', bytes: Uint8Array.from(v, (x) => x & 0xff) });
    if (s.bits === 16 || max <= 0xffff) {
      out.push({ method: 'high byte', bytes: Uint8Array.from(v, (x) => (x >> 8) & 0xff) });
      out.push({
        method: '16-bit big-endian',
        bytes: Uint8Array.from(v.flatMap((x) => [(x >> 8) & 0xff, x & 0xff])),
      });
    }
    if (s.bits === 32 && max > 0xffff) {
      out.push({ method: 'high byte (bits 31-24)', bytes: Uint8Array.from(v, (x) => x >>> 24) });
      out.push({
        method: '32-bit big-endian',
        bytes: Uint8Array.from(
          v.flatMap((x) => [x >>> 24, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff]),
        ),
      });
    }
  }
  if (min > 0 && max - min <= 0xff && max - min >= 0x20)
    out.push({ method: `value − ${min}`, bytes: Uint8Array.from(v, (x) => x - min) });
  if (distinct.length === 2 && v.length >= 8) {
    const hi = distinct[1]!;
    out.push({ method: `bits (${hi} = 1)`, bytes: bitsToBytes(v.map((x) => (x === hi ? 1 : 0))) });
    out.push({
      method: `bits (${distinct[0]} = 1)`,
      bytes: bitsToBytes(v.map((x) => (x === hi ? 0 : 1))),
    });
  } else if (s.field.startsWith('Time') && v.length >= 8 && max >= 2 * Math.max(1, min)) {
    const mid = (max + min) / 2;
    out.push({
      method: `bits (> ${Math.round(mid)} ms = 1)`,
      bytes: bitsToBytes(v.map((x) => (x > mid ? 1 : 0))),
    });
    out.push({
      method: `bits (< ${Math.round(mid)} ms = 1)`,
      bytes: bitsToBytes(v.map((x) => (x > mid ? 0 : 1))),
    });
  }
  return out;
}

const MIN_VALUES = 4;

export function hunt(
  series: Series[],
  flagPattern?: string,
): { candidates: Candidate[]; tested: Tested[] } {
  const re = buildFlagRegex(flagPattern);
  const candidates: Candidate[] = [];
  const tested: Tested[] = [];
  for (const s of series) {
    const v = s.values;
    const base = { flow: s.flow, field: s.field, n: v.length };
    if (v.length < MIN_VALUES) {
      tested.push({ ...base, verdict: 'short' });
      continue;
    }
    if (v.every((x) => x === v[0])) {
      tested.push({ ...base, verdict: 'constant' });
      continue;
    }
    const step = v[1]! - v[0]!;
    if (step !== 0 && v.every((x, i) => i === 0 || x - v[i - 1]! === step)) {
      tested.push({ ...base, verdict: 'counter' });
      continue;
    }
    let found = false;
    for (const d of decodings(s)) {
      if (d.bytes.length < 4) continue;
      const text = latin(d.bytes);
      const pr = printableRatio(d.bytes);
      // A flag made of printable characters only: a stray match in binary noise is not one.
      const flag =
        findFlags(text, re, 5).find((m) => /^[\x20-\x7e]+$/.test(m.value))?.value ?? null;
      if (!flag && (pr < 0.9 || (s.field === PAYLOAD_LENGTH && !wordy(text)))) continue;
      found = true;
      candidates.push({
        flow: s.flow,
        field: s.field,
        method: d.method,
        bytes: d.bytes,
        text,
        printable: pr,
        flag,
      });
    }
    tested.push({ ...base, verdict: found ? 'found' : 'noise' });
  }
  candidates.sort(
    (a, b) =>
      Number(!!b.flag) - Number(!!a.flag) ||
      b.printable * Math.log2(b.bytes.length + 1) - a.printable * Math.log2(a.bytes.length + 1),
  );
  return { candidates, tested };
}

/** Destination ports in order, per source → destination, when they look like a knock sequence. */
export function knockSequences(series: Series[]): { flow: string; ports: number[] }[] {
  const out: { flow: string; ports: number[] }[] = [];
  for (const s of series) {
    if (!/Destination Port$/.test(s.field)) continue;
    const distinct = new Set(s.values);
    if (distinct.size >= 3 && s.values.length <= 64) out.push({ flow: s.flow, ports: s.values });
  }
  return out;
}
