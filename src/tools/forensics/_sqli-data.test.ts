import { describe, expect, it } from 'vitest';
import {
  applyWaf,
  buildPayloads,
  curlCommand,
  fetchSnippet,
  guessContext,
  sqlmapCommand,
  type Target,
  urlEncodePayload,
  type Waf,
} from './_sqli-data';

const noWaf: Waf = { comment: '--', urlEncode: false, randomCase: false, bfPrefix: false };

describe('sqli data', () => {
  it('1. POST + auth bypass MySQL → correct fetch / curl / sqlmap', () => {
    const t: Target = { url: 'https://site.tld/login.php', param: 'username', method: 'POST' };
    const raw = buildPayloads('auth-bypass', 'mysql').find((p) =>
      p.value.includes('COMMENT'),
    )!.value;
    const payload = applyWaf(raw, noWaf);
    expect(payload).toContain('-- '); // comment terminator injected

    const f = fetchSnippet(t, payload, noWaf);
    expect(f).toContain('"POST"');
    expect(f).toContain('username=');
    expect(f).toContain('application/x-www-form-urlencoded');

    const c = curlCommand(t, payload, noWaf);
    expect(c).toContain('--data-urlencode');
    expect(c).toContain('username=');

    const s = sqlmapCommand(t, 'auth-bypass', 'mysql', noWaf);
    expect(s).toContain('--data');
    expect(s).toContain('--dbms=MySQL');
    expect(s).toMatch(/-p 'username'/);
  });

  it('2. UNION PostgreSQL → right column count and syntax', () => {
    const ps = buildPayloads('union', 'postgresql', 4);
    const union = ps.find((p) => p.value.includes('UNION SELECT NULL'))!.value;
    expect(union.match(/NULL/g)!.length).toBe(4); // exactly 4 columns
    const ver = ps.find((p) => p.value.includes('version()'))!.value;
    expect(ver).toContain('UNION SELECT version()');
    const order = ps.find((p) => p.value.includes('ORDER BY'))!.value;
    expect(order).toContain('ORDER BY 4');
  });

  it('3. time-blind MSSQL → correct WAITFOR payload', () => {
    const ps = buildPayloads('time-blind', 'mssql');
    expect(ps.some((p) => p.value.includes("WAITFOR DELAY '0:0:5'"))).toBe(true);
  });

  it('4. %bf prefix + # comment are injected into the output', () => {
    const waf: Waf = { comment: '#', urlEncode: true, randomCase: false, bfPrefix: true };
    const raw = buildPayloads('auth-bypass', 'mysql').find((p) =>
      p.value.includes('COMMENT'),
    )!.value;
    const payload = applyWaf(raw, waf);
    expect(payload).toContain('#'); // hash comment, not --
    expect(payload).not.toContain('-- ');
    const enc = urlEncodePayload(payload, waf);
    expect(enc).toContain('%bf%27'); // multibyte quote bypass
    expect(enc).toContain('%23'); // the # is url-encoded
    // and it surfaces in the fetch snippet
    const t: Target = { url: 'https://site.tld/p', param: 'id', method: 'GET' };
    expect(fetchSnippet(t, payload, waf)).toContain('%bf%27');
  });

  it('5. pasted context → coherent injection type + DBMS + params', () => {
    const pasted =
      '<form action="/search.php" method="POST">\n' +
      '<input name="q" value="">\n</form>\n' +
      'Warning: You have an error in your SQL syntax near ... (MySQLSyntaxErrorException)';
    const g = guessContext(pasted);
    expect(g.dbms).toBe('mysql');
    expect(g.method).toBe('POST');
    expect(g.params).toContain('q');
    expect(g.techniques).toContain('auth-bypass');
  });

  it('randomCase is deterministic (no RNG) and keeps it runnable', () => {
    const waf: Waf = { comment: '--', urlEncode: false, randomCase: true, bfPrefix: false };
    const raw = buildPayloads('union', 'mysql', 2).find((p) => p.value.includes('UNION'))!.value;
    expect(applyWaf(raw, waf)).toBe(applyWaf(raw, waf)); // same twice
  });

  it('error-based without a primitive degrades gracefully (SQLite)', () => {
    const ps = buildPayloads('error-based', 'sqlite');
    expect(ps[0]!.value).toContain('boolean- or time-blind');
  });
});
