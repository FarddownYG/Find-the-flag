import { ToolError } from '../../core/errors';
import { toolT } from '../../i18n/tool-text';

const T = toolT('ip-calc');

export const MAX_LINES = 200;
const MAX_V4 = 0xffffffffn;

export interface Parsed4 {
  family: 4;
  addr: number;
  prefix: number;
  /** True when the user gave no prefix or mask. */
  implicit: boolean;
}
export interface Parsed6 {
  family: 6;
  addr: bigint;
  prefix: number;
  implicit: boolean;
}
export type Parsed = Parsed4 | Parsed6;

// ---------- IPv4 ----------

/** Dotted decimal "a.b.c.d" -> 32-bit number, or null. Leading zeros are ambiguous (octal): rejected. */
export function parseDotted(s: string): number | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const part = m[i]!;
    if (part.length > 1 && part[0] === '0') return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const parseBinaryDotted = (s: string): number | null =>
  /^[01]{8}(\.[01]{8}){3}$/.test(s) ? parseInt(s.replace(/\./g, ''), 2) : null;

/** Any accepted IPv4 spelling: dotted, integer, 0x hex, dotted binary. */
export function parseV4Address(token: string): number | null {
  const bin = parseBinaryDotted(token);
  if (bin !== null) return bin;
  const dotted = parseDotted(token);
  if (dotted !== null) return dotted;
  if (/^\d{1,10}$/.test(token)) {
    const v = BigInt(token);
    return v <= MAX_V4 ? Number(v) : null;
  }
  if (/^0x[0-9a-f]{1,8}$/i.test(token)) return parseInt(token.slice(2), 16);
  return null;
}

export const v4ToString = (n: number): string =>
  [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export const maskOf = (prefix: number): number =>
  prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;

/** Prefix length of a contiguous netmask, or -1. */
function prefixOfMask(mask: number): number {
  const inv = ~mask >>> 0;
  if ((inv & (inv + 1)) >>> 0 !== 0) return -1;
  return 32 - (inv === 0 ? 0 : inv.toString(2).length);
}

// ---------- IPv6 ----------

export function parseV6(input: string): bigint | null {
  let s = input.replace(/%.*$/, '');
  if (!/^[0-9a-f:.]+$/i.test(s) || s.includes(':::')) return null;
  const dot = s.lastIndexOf('.');
  if (dot >= 0) {
    const cut = s.lastIndexOf(':');
    const v4 = parseDotted(s.slice(cut + 1));
    if (cut < 0 || v4 === null) return null;
    s = `${s.slice(0, cut + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (h: string): string[] | null => {
    if (h === '') return [];
    const g = h.split(':');
    return g.every((x) => /^[0-9a-f]{1,4}$/i.test(x)) ? g : null;
  };
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  if (!head || !tail) return null;
  let all: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    all = [...head, ...Array<string>(fill).fill('0'), ...tail];
  } else {
    if (head.length !== 8) return null;
    all = head;
  }
  return BigInt(`0x${all.map((g) => g.padStart(4, '0')).join('')}`);
}

export const groupsOf = (n: bigint): number[] =>
  Array.from({ length: 8 }, (_, i) => Number((n >> BigInt((7 - i) * 16)) & 0xffffn));

export const expand6 = (n: bigint): string =>
  groupsOf(n)
    .map((g) => g.toString(16).padStart(4, '0'))
    .join(':');

/** RFC 5952: lowercase, longest run (at least two) of zero groups becomes "::", first one on a tie. */
export function compress6(n: bigint): string {
  const g = groupsOf(n);
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

// ---------- one line ----------

export function parseLine(line: string, n: number): Parsed {
  const tokens = line
    .trim()
    .split(/\s*\/\s*|\s+/)
    .filter(Boolean);
  if (tokens.length === 0 || tokens.length > 2)
    throw new ToolError(T('error.badLine', { n, line }));
  const addrToken = tokens[0]!;
  const second = tokens[1];
  if (addrToken.includes(':')) {
    const addr = parseV6(addrToken);
    if (addr === null) throw new ToolError(T('error.badAddress', { n, token: addrToken }));
    if (second === undefined) return { family: 6, addr, prefix: 128, implicit: true };
    if (!/^\d{1,3}$/.test(second) || Number(second) > 128)
      throw new ToolError(T('error.prefix6', { n, token: second }));
    return { family: 6, addr, prefix: Number(second), implicit: false };
  }
  const addr = parseV4Address(addrToken);
  if (addr === null) throw new ToolError(T('error.badAddress', { n, token: addrToken }));
  if (second === undefined) return { family: 4, addr, prefix: 32, implicit: true };
  if (/^\d{1,3}$/.test(second)) {
    if (Number(second) > 32) throw new ToolError(T('error.prefix4', { n, token: second }));
    return { family: 4, addr, prefix: Number(second), implicit: false };
  }
  const mask = parseDotted(second);
  if (mask === null) throw new ToolError(T('error.badMask', { n, token: second }));
  const prefix = prefixOfMask(mask);
  if (prefix < 0) throw new ToolError(T('error.maskGaps', { n, token: second }));
  return { family: 4, addr, prefix, implicit: false };
}

// ---------- classification ----------

const inV4 = (a: number, base: string, prefix: number): boolean => {
  const b = parseDotted(base)!;
  const m = maskOf(prefix);
  return (a & m) >>> 0 === (b & m) >>> 0;
};

export function typeV4(a: number): string {
  if (a === 0) return T('type.unspecified');
  if (a === 0xffffffff) return T('type.broadcast');
  if (inV4(a, '0.0.0.0', 8)) return T('type.thisNetwork');
  if (inV4(a, '10.0.0.0', 8) || inV4(a, '172.16.0.0', 12) || inV4(a, '192.168.0.0', 16))
    return T('type.private');
  if (inV4(a, '100.64.0.0', 10)) return T('type.cgnat');
  if (inV4(a, '127.0.0.0', 8)) return T('type.loopback');
  if (inV4(a, '169.254.0.0', 16)) return T('type.linkLocal');
  if (inV4(a, '192.0.2.0', 24) || inV4(a, '198.51.100.0', 24) || inV4(a, '203.0.113.0', 24))
    return T('type.documentation');
  if (inV4(a, '198.18.0.0', 15)) return T('type.benchmark');
  if (inV4(a, '192.0.0.0', 24)) return T('type.ietf');
  if (inV4(a, '192.88.99.0', 24)) return T('type.relay6to4');
  if (inV4(a, '224.0.0.0', 4)) return T('type.multicast');
  if (inV4(a, '240.0.0.0', 4)) return T('type.reserved');
  return T('type.public');
}

export function classOf(a: number): string {
  const top = a >>> 24;
  if (top < 128) return 'A';
  if (top < 192) return 'B';
  if (top < 224) return 'C';
  if (top < 240) return 'D (multicast)';
  return 'E (reserved)';
}

const SCOPES: Record<number, string> = {
  1: 'interface-local',
  2: 'link-local',
  3: 'realm-local',
  4: 'admin-local',
  5: 'site-local',
  8: 'organization-local',
  14: 'global',
};

const inV6 = (a: bigint, base: string, prefix: number): boolean => {
  const b = parseV6(base)!;
  const shift = BigInt(128 - prefix);
  return a >> shift === b >> shift;
};

export function typeV6(a: bigint): string {
  if (a === 0n) return T('type.unspecified');
  if (a === 1n) return T('type.loopback');
  if (inV6(a, '::ffff:0:0', 96)) return T('type.v4mapped');
  if (inV6(a, '64:ff9b::', 96)) return T('type.nat64');
  if (inV6(a, '2001:db8::', 32)) return T('type.documentation');
  if (inV6(a, '2001::', 32)) return T('type.teredo');
  if (inV6(a, '2002::', 16)) return T('type.sixToFour');
  if (inV6(a, 'fe80::', 10)) return T('type.linkLocal');
  if (inV6(a, 'fc00::', 7)) return T('type.ula');
  if (inV6(a, 'ff00::', 8)) {
    const scope = groupsOf(a)[0]! & 0xf;
    return T('type.multicast6', { scope: SCOPES[scope] ?? String(scope) });
  }
  if (inV6(a, '2000::', 3)) return T('type.globalUnicast');
  return T('type.reserved');
}

/** The IPv4 address carried by an IPv4-mapped, NAT64, 6to4 or Teredo address, with how it is carried. */
export function embeddedV4(a: bigint): { label: string; v4: number }[] {
  const low32 = Number(a & 0xffffffffn);
  const g = groupsOf(a);
  if (inV6(a, '::ffff:0:0', 96) || inV6(a, '64:ff9b::', 96))
    return [{ label: T('embedded.last32'), v4: low32 }];
  if (inV6(a, '2002::', 16)) return [{ label: T('embedded.sixToFour'), v4: g[1]! * 65536 + g[2]! }];
  if (inV6(a, '2001::', 32))
    return [
      { label: T('embedded.teredoServer'), v4: g[2]! * 65536 + g[3]! },
      { label: T('embedded.teredoClient'), v4: ~low32 >>> 0 },
    ];
  return [];
}
