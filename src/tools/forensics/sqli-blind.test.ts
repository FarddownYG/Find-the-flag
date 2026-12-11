import { describe, expect, it } from 'vitest';
import {
  buildBookmarklet,
  buildPayloads,
  buildSnippet,
  parseRequest,
  type SnippetInput,
  sqlmapCommand,
} from './_sqli';

const base: SnippetInput = {
  dbms: 'sqlite',
  technique: 'boolean',
  quote: 'single',
  row: "username='admin'",
  column: 'password',
  delay: 3,
  url: 'http://challenge/ch10/',
  userField: 'username',
  injectField: 'password',
  oracle: 'Welcome back',
  maxLen: 40,
};

describe('buildPayloads', () => {
  it('uses unicode() for SQLite and comments the tail', () => {
    const p = buildPayloads(base);
    const cmp = p.find((x) => x.purpose === 'charCmp')!;
    expect(cmp.payload).toContain('unicode(substr(password,1,1))>109');
    expect(cmp.payload).toContain('-- -');
    expect(cmp.payload).toContain("username='admin'");
  });

  it('uses ascii() for MySQL', () => {
    const p = buildPayloads({ ...base, dbms: 'mysql' });
    expect(p.find((x) => x.purpose === 'charCmp')!.payload).toContain(
      'ascii(substr(password,1,1))',
    );
  });

  it('emits pg_sleep for PostgreSQL time-based', () => {
    const p = buildPayloads({ ...base, dbms: 'postgres', technique: 'time' });
    expect(p.some((x) => x.payload.includes('pg_sleep'))).toBe(true);
  });

  it('double-quote closure switches the quote char', () => {
    const p = buildPayloads({ ...base, quote: 'double' });
    expect(p[0]!.payload.startsWith('" OR')).toBe(true);
  });

  it('omits the row filter when the target row is empty', () => {
    const p = buildPayloads({ ...base, row: '' });
    expect(p.some((x) => x.purpose === 'targetRow')).toBe(false);
    expect(p.find((x) => x.purpose === 'charEq')!.payload).not.toContain('AND');
  });
});

describe('buildSnippet', () => {
  it('produces a runnable extraction loop with the oracle and inlined URL', () => {
    const s = buildSnippet(base);
    expect(s).toContain('new URLSearchParams()');
    expect(s).toContain('"Welcome back"');
    expect(s).toContain('"http://challenge/ch10/"');
    expect(s).toContain('unicode(substr(password,');
    expect(s).toContain('String.fromCharCode(lo)');
    expect(s).toContain('RESULT =');
  });

  it('time-based script measures elapsed time instead of matching text', () => {
    const s = buildSnippet({ ...base, technique: 'time' });
    expect(s).toContain('performance.now()');
    expect(s).not.toContain('.includes("Welcome back")');
  });

  it('falls back to location.href when no URL is known', () => {
    const s = buildSnippet({ ...base, url: '' });
    expect(s).toContain('const URL = location.href;');
  });
});

describe('buildBookmarklet', () => {
  it('is a single-line javascript: URL', () => {
    const b = buildBookmarklet(buildSnippet(base));
    expect(b.startsWith('javascript:')).toBe(true);
    expect(b).not.toContain('\n');
  });
});

describe('sqlmapCommand', () => {
  it('maps DBMS and boolean technique with the true string', () => {
    expect(sqlmapCommand(base)).toContain('--dbms=sqlite');
    expect(sqlmapCommand(base)).toContain('--technique=B');
    expect(sqlmapCommand(base)).toContain('--string="Welcome back"');
  });

  it('uses technique T for time-based', () => {
    expect(sqlmapCommand({ ...base, technique: 'time' })).toContain('--technique=T');
  });
});

describe('parseRequest', () => {
  it('reads URL and POST fields from a Copy-as-cURL line', () => {
    const r = parseRequest(
      `curl 'http://host/ch10/' -H 'Cookie: PHPSESSID=abc' --data 'username=admin&password=x'`,
    );
    expect(r.url).toBe('http://host/ch10/');
    expect(r.fields).toEqual(['username', 'password']);
    expect(r.cookie).toContain('PHPSESSID=abc');
  });

  it('reads a bare URL', () => {
    expect(parseRequest('https://challenge01.example/ch10/').url).toBe(
      'https://challenge01.example/ch10/',
    );
  });

  it('returns empty for empty input', () => {
    expect(parseRequest('   ').fields).toEqual([]);
  });
});
