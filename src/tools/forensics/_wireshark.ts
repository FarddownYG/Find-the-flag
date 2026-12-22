/**
 * Wireshark display-filter helpers: a small field dictionary, an explainer that paraphrases a
 * display filter field by field and flags the classic traps, and a builder that turns the
 * capture-filter (BPF) syntax people paste by mistake into the display-filter Wireshark wants.
 * Pure functions, no Wireshark and no network — everything is a lookup or a string transform.
 */

/** Plain-English meaning of the display-filter fields that show up most in CTF traffic. */
export const FIELDS: Record<string, string> = {
  'ip.addr': 'IPv4 address, either source or destination',
  'ip.src': 'IPv4 source address',
  'ip.dst': 'IPv4 destination address',
  'ip.ttl': 'IPv4 time-to-live',
  'ip.proto': 'IPv4 protocol number',
  'ip.flags.mf': 'IPv4 "more fragments" flag',
  'ip.id': 'IPv4 identification field',
  'ipv6.addr': 'IPv6 address, either source or destination',
  'ipv6.src': 'IPv6 source address',
  'ipv6.dst': 'IPv6 destination address',
  'eth.addr': 'Ethernet (MAC) address, either source or destination',
  'eth.src': 'Ethernet source MAC',
  'eth.dst': 'Ethernet destination MAC',
  'eth.type': 'EtherType',
  'arp.opcode': 'ARP operation (1 request, 2 reply)',
  'vlan.id': '802.1Q VLAN identifier',
  'tcp.port': 'TCP port, either source or destination',
  'tcp.srcport': 'TCP source port',
  'tcp.dstport': 'TCP destination port',
  'tcp.flags': 'TCP flags byte',
  'tcp.flags.syn': 'TCP SYN flag',
  'tcp.flags.ack': 'TCP ACK flag',
  'tcp.flags.reset': 'TCP RST flag',
  'tcp.flags.fin': 'TCP FIN flag',
  'tcp.seq': 'TCP sequence number',
  'tcp.stream': 'TCP stream index (one conversation)',
  'tcp.analysis.retransmission': 'TCP retransmission (expert info)',
  'tcp.len': 'TCP payload length',
  'udp.port': 'UDP port, either source or destination',
  'udp.srcport': 'UDP source port',
  'udp.dstport': 'UDP destination port',
  'icmp.type': 'ICMP message type',
  'icmp.code': 'ICMP code',
  'http.request.method': 'HTTP request method',
  'http.request.uri': 'HTTP request URI',
  'http.host': 'HTTP Host header',
  'http.response.code': 'HTTP status code',
  'http.user_agent': 'HTTP User-Agent header',
  'http.cookie': 'HTTP Cookie header',
  'http.authorization': 'HTTP Authorization header',
  'dns.qry.name': 'DNS query name',
  'dns.qry.type': 'DNS query type',
  'dns.flags.response': 'DNS response flag',
  'dns.a': 'DNS A-record answer',
  'tls.handshake.type': 'TLS handshake message type',
  'tls.handshake.extensions_server_name': 'TLS SNI (server name)',
  'tls.record.version': 'TLS record version',
  'ssh.protocol': 'SSH identification string',
  'ftp.request.command': 'FTP command',
  'smb.cmd': 'SMB command',
  'smb2.cmd': 'SMB2 command',
  'frame.len': 'frame length in bytes',
  'frame.number': 'frame number in the capture',
  'frame.time': 'frame timestamp',
  'data.data': 'raw payload bytes',
};

/** Bare protocol words that are valid display filters on their own. */
export const PROTOCOLS = new Set([
  'ip',
  'ipv6',
  'tcp',
  'udp',
  'icmp',
  'icmpv6',
  'arp',
  'eth',
  'http',
  'http2',
  'dns',
  'tls',
  'ssl',
  'ssh',
  'ftp',
  'smb',
  'smb2',
  'dhcp',
  'bootp',
  'snmp',
  'telnet',
  'ntp',
  'vlan',
  'gre',
  'stp',
]);

const OPS: Record<string, string> = {
  '==': 'equals',
  eq: 'equals',
  '!=': 'is not',
  ne: 'is not',
  '>': 'is greater than',
  gt: 'is greater than',
  '<': 'is less than',
  lt: 'is less than',
  '>=': 'is at least',
  ge: 'is at least',
  '<=': 'is at most',
  le: 'is at most',
  contains: 'contains',
  matches: 'matches regex',
  in: 'is one of',
};

export interface Explanation {
  /** One readable sentence paraphrasing the whole filter. */
  paraphrase: string;
  /** Each field used and its meaning. */
  fields: { field: string; meaning: string }[];
  /** Gotchas worth a warning. */
  warnings: string[];
}

const TOKEN = /&&|\|\||==|!=|>=|<=|[<>]|\(|\)|!|"[^"]*"|\/[^/]+\/|[A-Za-z0-9_][A-Za-z0-9_.:]*|\S/g;

/** Explain a Wireshark display filter: paraphrase it, list its fields, flag the classic traps. */
export function explainFilter(src: string): Explanation {
  const text = src.trim();
  const tokens = text.match(TOKEN) ?? [];
  const words: string[] = [];
  const fields: { field: string; meaning: string }[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];

  for (const tok of tokens) {
    if (tok === '&&' || tok === 'and') words.push('AND');
    else if (tok === '||' || tok === 'or') words.push('OR');
    else if (tok === '!' || tok === 'not') words.push('NOT');
    else if (tok === '(') words.push('(');
    else if (tok === ')') words.push(')');
    else if (OPS[tok]) words.push(OPS[tok]);
    else if (/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(tok)) {
      // Looks like a field (has a dot). Record it; use the dictionary when we know it.
      const meaning = FIELDS[tok];
      if (!seen.has(tok)) {
        seen.add(tok);
        fields.push({ field: tok, meaning: meaning ?? 'protocol field' });
      }
      words.push(meaning ? `“${meaning}”` : tok);
    } else if (PROTOCOLS.has(tok.toLowerCase())) {
      words.push(`${tok} traffic`);
    } else {
      words.push(tok);
    }
  }

  // Classic traps.
  // Fields that hold two values per packet (source and destination).
  const twice = /\b((?:ip|ipv6|eth)\.addr|(?:tcp|udp)\.port)\s*(?:!=|ne\b)/.exec(text)?.[1];
  if (twice)
    warnings.push(
      `\`${twice} != x\` depends on the version. Since Wireshark 3.6 it hides x on both sides, like \`!(${twice} == x)\`. Before, it was true as soon as ONE side differs, so it hid almost nothing. \`!(${twice} == x)\` is right everywhere.`,
    );
  if (/(^|[^<>=!])=(?!=)/.test(text))
    warnings.push('A single `=` is not a comparison. Wireshark uses `==` (or `eq`).');
  if (/\b(host|net|ether|port|portrange)\b/i.test(text) && !/\./.test(text.split(/\s+/)[0] ?? ''))
    warnings.push(
      'Words like `host`, `port`, `ether`, `net` are capture-filter (BPF) syntax, not display-filter syntax. Switch to Build mode to convert them.',
    );
  if (/\bip\.addr\s*==/.test(text))
    warnings.push(
      '`ip.addr == x` matches x as source OR destination; use `ip.src` / `ip.dst` to pin the direction.',
    );

  return {
    paraphrase: words
      .join(' ')
      .replace(/\s+([)])/g, '$1')
      .replace(/([(])\s+/g, '$1'),
    fields,
    warnings,
  };
}

const IP = /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/;
const IP6 = /^[0-9a-f:]+(\/\d{1,3})?$/i;
const MAC = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;

export interface BuiltClause {
  from: string;
  to: string;
}

export interface BuildResult {
  filter: string;
  clauses: BuiltClause[];
  warnings: string[];
}

const ipField = (v: string): string => (v.includes(':') && IP6.test(v) ? 'ipv6' : 'ip');

function clause(src: string): string | null {
  const s = src.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  const low = s.toLowerCase();

  // direction + host
  let m = /^(?:(src|source|dst|dest|destination)\s+)?host\s+(\S+)$/.exec(low);
  if (m) {
    const dir = m[1]?.startsWith('s') ? 'src' : m[1] ? 'dst' : 'addr';
    const v = s.split(/\s+/).pop()!;
    return `${ipField(v)}.${dir} == ${v}`;
  }
  // net / cidr
  m = /^net\s+(\S+)$/.exec(low);
  if (m) return `${ipField(m[1]!)}.addr == ${s.split(/\s+/).pop()}`;
  // proto port N  (tcp port 80 / udp dst port 53 / port 443)
  m = /^(?:(tcp|udp)\s+)?(?:(src|dst)\s+)?port\s+(\d+)$/.exec(low);
  if (m) {
    const proto = m[1];
    const dir = m[2] === 'src' ? 'srcport' : m[2] === 'dst' ? 'dstport' : 'port';
    const n = m[3];
    if (proto) return `${proto}.${dir} == ${n}`;
    return dir === 'port'
      ? `(tcp.port == ${n} || udp.port == ${n})`
      : `(tcp.${dir} == ${n} || udp.${dir} == ${n})`;
  }
  // ether host / src / dst
  m = /^ether\s+(?:(src|dst)\s+)?host\s+(\S+)$/.exec(low);
  if (m) {
    const dir = m[1] === 'src' ? 'src' : m[1] === 'dst' ? 'dst' : 'addr';
    return `eth.${dir} == ${s.split(/\s+/).pop()}`;
  }
  // vlan N
  m = /^vlan\s+(\d+)$/.exec(low);
  if (m) return `vlan.id == ${m[1]}`;
  // bare protocol
  if (PROTOCOLS.has(low)) return low;
  // bare MAC / IP / IPv6
  if (MAC.test(s)) return `eth.addr == ${s.toLowerCase()}`;
  if (IP.test(s)) return `ip.addr == ${s}`;
  if (s.includes(':') && IP6.test(s)) return `ipv6.addr == ${s}`;
  // already a display-filter fragment (has a dotted field) — keep as-is
  if (/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+/.test(s)) return s;
  return null;
}

/**
 * Build a display filter from simple clauses (capture-filter / BPF style or plain words), joined
 * with `&&`. Clauses are separated by newlines, commas, or the words `and` / `&&`.
 */
export function buildFilter(src: string): BuildResult {
  // Cut on the separators, but never inside a quoted string or a {set}.
  const raw = (src.match(/"[^"\n]*"|\{[^}\n]*\}|\r?\n|,|\band\b|&&|[\s\S]/gi) ?? [])
    .reduce<string[]>(
      (acc, tok) => {
        if (/^(?:\r?\n|,|and|&&)$/i.test(tok)) acc.push('');
        else acc[acc.length - 1] += tok;
        return acc;
      },
      [''],
    )
    .map((c) => c.trim())
    .filter(Boolean);
  const clauses: BuiltClause[] = [];
  const warnings: string[] = [];
  for (const r of raw) {
    const built = clause(r);
    if (built) clauses.push({ from: r, to: built });
    else warnings.push(`Could not turn “${r}” into a display filter.`);
  }
  // A clause kept as it was may hold its own "or": in brackets, or && would split it.
  const hasOr = (c: string) => /\|\||\bor\b/i.test(c.replace(/"[^"]*"/g, ''));
  const filter = clauses
    .map(({ to }) => (clauses.length > 1 && hasOr(to) && !/^\([^()]*\)$/.test(to) ? `(${to})` : to))
    .join(' && ');
  return { filter, clauses, warnings };
}
