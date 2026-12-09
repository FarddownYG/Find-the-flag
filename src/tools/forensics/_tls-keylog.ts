export interface KeylogEntry {
  label: string;
  clientRandom: Uint8Array;
  secret: Uint8Array;
}

export const TLS13_LABELS: readonly string[] = [
  'CLIENT_EARLY_TRAFFIC_SECRET',
  'CLIENT_HANDSHAKE_TRAFFIC_SECRET',
  'SERVER_HANDSHAKE_TRAFFIC_SECRET',
  'CLIENT_TRAFFIC_SECRET_0',
  'SERVER_TRAFFIC_SECRET_0',
  'EXPORTER_SECRET',
];

function hexToBytes(h: string): Uint8Array | null {
  if (h.length === 0 || h.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(h)) return null;
  return Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
}

/** Parses NSS key log text (`LABEL <client_random hex> <secret hex>`); comments, blanks and malformed lines are skipped. */
export function parseKeylog(text: string): KeylogEntry[] {
  const out: KeylogEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 3) continue;
    const clientRandom = hexToBytes(parts[1]!);
    const secret = hexToBytes(parts[2]!);
    if (!clientRandom || !secret) continue;
    out.push({ label: parts[0]!, clientRandom, secret });
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Master secret of the first CLIENT_RANDOM entry matching the given client random. */
export function masterForClientRandom(
  entries: KeylogEntry[],
  clientRandom: Uint8Array,
): Uint8Array | null {
  const e = entries.find(
    (x) => x.label === 'CLIENT_RANDOM' && sameBytes(x.clientRandom, clientRandom),
  );
  return e ? e.secret : null;
}

export function hasTls13Secrets(entries: KeylogEntry[]): boolean {
  return entries.some((e) => TLS13_LABELS.includes(e.label));
}

/** Secret of the entry with exactly this label and client random, or null. */
export function secretByLabel(
  entries: KeylogEntry[],
  label: string,
  clientRandom: Uint8Array,
): Uint8Array | null {
  const e = entries.find((x) => x.label === label && sameBytes(x.clientRandom, clientRandom));
  return e ? e.secret : null;
}
