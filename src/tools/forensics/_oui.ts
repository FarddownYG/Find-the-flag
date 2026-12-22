/**
 * Offline MAC / OUI vendor lookup. The ~0.9 MiB IEEE-derived table lives in `_oui-data.txt` and
 * is pulled in with a dynamic import, so it becomes its own chunk and never weighs on the initial
 * load of the other tools. These helpers are pure: parsing, bit maths and the lookup take data in
 * and give data back, which keeps them testable without the browser or the real table.
 */

export interface OuiEntry {
  /** Assignment prefix, lower-case hex, no separators (as many nibbles as the mask covers). */
  hex: string;
  /** Significant bits of the prefix (24 for a classic OUI, 28 / 36 for MA-M / MA-S, 48 for a
   * well-known address, and a few odd values such as 25 for the IPv4 multicast block). */
  bits: number;
  /** Short vendor tag. */
  short: string;
  /** Full organisation name (falls back to the short tag when the source gives only one). */
  long: string;
}

export interface OuiTable {
  /** Entries whose mask is at least 24 bits, grouped by their first 24 bits (6 hex). */
  byOui: Map<string, OuiEntry[]>;
  /** The few entries whose mask is under 24 bits (e.g. the 33:33 IPv6 multicast block). */
  wide: OuiEntry[];
}

/** Parse the compact "hex<TAB>bits<TAB>short[<TAB>long]" asset into a lookup structure. */
export function parseOuiTable(raw: string): OuiTable {
  const byOui = new Map<string, OuiEntry[]>();
  const wide: OuiEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const [hex, bitsStr, short, long] = line.split('\t');
    if (!hex || !bitsStr || !short) continue;
    const bits = Number(bitsStr);
    if (!Number.isFinite(bits)) continue;
    const entry: OuiEntry = { hex, bits, short, long: long || short };
    if (bits >= 24) {
      const key = hex.slice(0, 6);
      const bucket = byOui.get(key);
      if (bucket) bucket.push(entry);
      else byOui.set(key, [entry]);
    } else {
      wide.push(entry);
    }
  }
  // Longest mask first so the first match found is the most specific.
  for (const bucket of byOui.values()) bucket.sort((a, b) => b.bits - a.bits);
  wide.sort((a, b) => b.bits - a.bits);
  return { byOui, wide };
}

/** Six groups with one separator; macOS and BSD drop the leading zeros ("0:1b:63:84:5:e6"). */
const SIX =
  /^[0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5}$|^[0-9a-f]{2}([-. ])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}$/;
/** Three groups: an OUI alone. Not with dots, where "10.0.2.15" would be one. */
const THREE = /^[0-9a-f]{2}([-: ])[0-9a-f]{2}\1[0-9a-f]{2}$/;
/** Cisco and friends: three groups of four. */
const QUADS = /^[0-9a-f]{4}([-:. ])[0-9a-f]{4}\1[0-9a-f]{4}$/;
const BARE = /^(?:[0-9a-f]{6}|[0-9a-f]{12})$/;

export interface ParsedMac {
  /** 12 hex nibbles, lower-case, zero-padded when only an OUI was given. */
  hex12: string;
  /** How many leading bits the input actually pinned down (24 for an OUI, 48 for a full MAC). */
  knownBits: number;
  /** True when a full 48-bit address was given. */
  full: boolean;
}

/**
 * Accept a MAC in any common spelling — `aa:bb:cc:dd:ee:ff`, `aa-bb-...`, `aabb.ccdd.eeff`,
 * bare `aabbccddeeff`, or a 6-nibble OUI — and return a normalised form, or null if it is not one.
 * The groups must be those of a MAC: an IPv4 address or a date also has the right number of digits.
 */
export function parseMac(token: string): ParsedMac | null {
  const s = token
    .trim()
    .toLowerCase()
    .replace(/^[([{<"']+|[)\]}>"']+$/g, '')
    .replace(/^0x/, '');
  if (!SIX.test(s) && !THREE.test(s) && !QUADS.test(s) && !BARE.test(s)) return null;
  const hex = SIX.test(s)
    ? s
        .split(/[^0-9a-f]/)
        .map((g) => g.padStart(2, '0'))
        .join('')
    : s.replace(/[^0-9a-f]/g, '');
  return hex.length === 12
    ? { hex12: hex, knownBits: 48, full: true }
    : { hex12: `${hex}000000`, knownBits: 24, full: false };
}

/** The 48-bit address as a BigInt, from the 12-nibble form. */
function toValue(hex12: string): bigint {
  return BigInt('0x' + hex12);
}

/** Does `mac` fall under `entry`'s prefix, considering only the entry's significant bits? */
function covers(macVal: bigint, entry: OuiEntry): boolean {
  const shift = BigInt(48 - entry.bits);
  const prefix = toValue(entry.hex.padEnd(12, '0'));
  return macVal >> shift === prefix >> shift;
}

/**
 * Find the vendor for a parsed MAC. Only prefixes no longer than what the input pinned down are
 * considered, so an OUI-only query never claims a sub-OUI (MA-M / MA-S) assignment it cannot know.
 * Returns the most specific match, or null when the address is not registered.
 */
export function lookupOui(mac: ParsedMac, table: OuiTable): OuiEntry | null {
  const macVal = toValue(mac.hex12);
  const bucket = table.byOui.get(mac.hex12.slice(0, 6)) ?? [];
  let best: OuiEntry | null = null;
  for (const e of bucket) {
    if (e.bits <= mac.knownBits && covers(macVal, e) && (!best || e.bits > best.bits)) best = e;
  }
  for (const e of table.wide) {
    if (e.bits <= mac.knownBits && covers(macVal, e) && (!best || e.bits > best.bits)) best = e;
  }
  return best;
}

export interface MacBits {
  broadcast: boolean;
  /** Group bit (I/G) set: a multicast / group address, not a single interface. */
  multicast: boolean;
  /** Local bit (U/L) set: a locally administered address, not a vendor-burned-in one. */
  local: boolean;
}

/** The two meaningful bits of the first octet, plus the all-ones broadcast case. */
export function macBits(mac: ParsedMac): MacBits {
  const first = parseInt(mac.hex12.slice(0, 2), 16);
  return {
    broadcast: mac.full && mac.hex12 === 'ffffffffffff',
    multicast: (first & 0x01) === 0x01,
    local: (first & 0x02) === 0x02,
  };
}

/** Group the 12 nibbles as `aa:bb:cc:dd:ee:ff` (or `aa:bb:cc` for an OUI). */
export function formatMac(mac: ParsedMac): string {
  const n = mac.full ? 12 : 6;
  const parts: string[] = [];
  for (let i = 0; i < n; i += 2) parts.push(mac.hex12.slice(i, i + 2));
  return parts.join(':');
}

let cached: OuiTable | null = null;

/** Load (once) and parse the vendor table. The import is dynamic: the data is a lazy chunk. */
export async function loadOuiTable(): Promise<OuiTable> {
  if (cached) return cached;
  const mod = await import('./_oui-data.txt?raw');
  cached = parseOuiTable(mod.default);
  return cached;
}
