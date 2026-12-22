/**
 * SQL injection generator + cheatsheet. 100% client-side and offline: it only *builds* payloads and
 * the fetch / curl / sqlmap commands to paste against a target you are allowed to test. Find The
 * Flag never sends a request anywhere (no CORS, no third party). For your own CTF / authorised work.
 */
import { bool, defineTool, number, select, text, toggle } from '../../core/define';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import {
  applyWaf,
  buildPayloads,
  cheatsheet,
  commentSyntax,
  curlCommand,
  DBMS_LABELS,
  type Dbms,
  fetchSnippet,
  guessContext,
  info,
  type Method,
  sqlmapCommand,
  type Target,
  TECHNIQUE_LABELS,
  type Technique,
  type Waf,
} from './_sqli-data';

const T = toolT('sqli-generator');

interface Opts {
  mode: 'generate' | 'cheatsheet' | 'context';
  url: string;
  param: string;
  method: Method;
  technique: Technique;
  dbms: Dbms;
  columns: number;
  comment: '--' | '#' | '/**/';
  urlEncode: boolean;
  randomCase: boolean;
  bfPrefix: boolean;
}

const authorisedNote = (): Output => ({ type: 'note', level: 'warn', text: T('note.authorised') });
const offlineNote = (): Output => ({ type: 'note', level: 'success', text: T('note.offline') });

function generateMode(o: Opts): Output[] {
  const waf: Waf = {
    comment: o.comment,
    urlEncode: o.urlEncode,
    randomCase: o.randomCase,
    bfPrefix: o.bfPrefix,
  };
  const target: Target = { url: o.url.trim(), param: o.param.trim() || 'id', method: o.method };
  const raw = buildPayloads(o.technique, o.dbms, Math.max(1, Math.round(o.columns) || 3));
  const payloads = raw.map((p) => ({ label: p.label, value: applyWaf(p.value, waf) }));
  const primary =
    payloads.find((p) => p.value.includes('--') || p.value.includes('#')) ?? payloads[0]!;

  const out: Output[] = [
    authorisedNote(),
    {
      type: 'table',
      label: T('label.payloads', {
        tech: TECHNIQUE_LABELS[o.technique],
        dbms: DBMS_LABELS[o.dbms],
      }),
      columns: [T('col.what'), T('col.payload')],
      rows: payloads.map((p) => [p.label, p.value]),
    },
    { type: 'text', label: T('label.fetch'), value: fetchSnippet(target, primary.value, waf) },
    { type: 'text', label: T('label.curl'), value: curlCommand(target, primary.value, waf) },
    {
      type: 'text',
      label: T('label.sqlmap'),
      value: sqlmapCommand(target, o.technique, o.dbms, waf),
    },
  ];
  const sleepNote = info(o.dbms).sleepNote;
  if (sleepNote) out.push({ type: 'note', level: 'info', text: sleepNote });
  out.push({
    type: 'note',
    level: 'info',
    text: T('note.comments', { syntax: commentSyntax(o.dbms) }),
  });
  out.push(offlineNote());
  return out;
}

function cheatsheetMode(o: Opts): Output[] {
  const rows = cheatsheet(o.dbms);
  return [
    { type: 'note', level: 'info', text: T('note.cheatIntro', { dbms: DBMS_LABELS[o.dbms] }) },
    {
      type: 'table',
      label: T('label.cheatsheet', { dbms: DBMS_LABELS[o.dbms] }),
      columns: [T('col.technique'), T('col.goal'), T('col.query')],
      rows: rows.map((r) => [TECHNIQUE_LABELS[r.technique], r.goal, r.snippet]),
    },
    { type: 'note', level: 'info', text: T('note.comments', { syntax: commentSyntax(o.dbms) }) },
    { type: 'note', level: 'info', text: T('note.cheatSearch') },
  ];
}

function contextMode(input: string, o: Opts): Output[] {
  if (!input.trim()) return [{ type: 'note', level: 'warn', text: T('note.pasteSomething') }];
  const g = guessContext(input);
  const dbms = g.dbms ?? 'mysql';
  const out: Output[] = [
    {
      type: 'kv',
      label: T('label.guess'),
      entries: [
        [T('kv.dbms'), g.dbms ? DBMS_LABELS[g.dbms] : T('value.dbmsUnknown')],
        [T('kv.dbmsReason'), g.dbmsReason],
        [T('kv.method'), g.method],
        [T('kv.params'), g.params.length ? g.params.join(', ') : T('value.noParams')],
        [T('kv.techniques'), g.techniques.map((t) => TECHNIQUE_LABELS[t]).join(', ')],
      ],
    },
  ];
  // Adapted payloads for the first couple of suggested techniques.
  const waf: Waf = { comment: '--', urlEncode: false, randomCase: false, bfPrefix: false };
  for (const tech of g.techniques.slice(0, 2)) {
    const ps = buildPayloads(tech, dbms).map((p) => applyWaf(p.value, waf));
    out.push({
      type: 'text',
      label: `${TECHNIQUE_LABELS[tech]} · ${DBMS_LABELS[dbms]}`,
      value: ps.join('\n'),
    });
  }
  // One click to open the full generator with the guessed settings.
  out.push({
    type: 'actions',
    actions: [
      {
        label: T('action.toGenerator'),
        options: {
          mode: 'generate',
          dbms,
          method: g.method,
          param: g.params[0] ?? o.param,
          url: o.url,
          technique: g.techniques[0] ?? 'auth-bypass',
        },
      },
    ],
  });
  out.push(authorisedNote(), offlineNote());
  return out;
}

export default defineTool({
  id: 'sqli-generator',
  name: 'SQL injection generator',
  category: 'forensics',
  description:
    'Generate SQL injection payloads and ready-to-paste fetch / curl / sqlmap commands per technique and DBMS, with WAF-evasion options, plus a searchable cheatsheet. Builds strings only — it never sends a request.',
  tags: [
    'sqli',
    'sql injection',
    'union',
    'blind',
    'sqlmap',
    'waf',
    'bypass',
    'payload',
    'cheatsheet',
    'mysql',
    'postgresql',
    'mssql',
    'oracle',
    'sqlite',
  ],
  input: 'text',
  // The generator and the cheatsheet need no text, only the pasted-context mode does.
  runsEmpty: (o) => o.mode !== 'context',
  placeholder:
    'Context mode: paste the form or request (<form …>, a URL with params, an SQL error)',
  options: {
    mode: select(
      'Mode',
      [
        { value: 'generate', label: 'Generate' },
        { value: 'cheatsheet', label: 'Cheatsheet' },
        { value: 'context', label: 'From pasted context' },
      ],
      'generate',
      { segmented: true },
    ),
    url: text('Target URL / endpoint', '', {
      placeholder: 'https://target.example/item.php',
      hint: 'Your own target or an authorised CTF. Nothing is sent from here.',
      showIf: (v) => v.mode === 'generate',
    }),
    param: text('Parameter', 'id', { showIf: (v) => v.mode === 'generate' }),
    method: toggle('Method', ['GET', 'POST'], 'GET', { showIf: (v) => v.mode === 'generate' }),
    technique: select(
      'Injection type',
      [
        { value: 'auth-bypass', label: 'Auth bypass' },
        { value: 'union', label: 'UNION' },
        { value: 'boolean-blind', label: 'Boolean-blind' },
        { value: 'time-blind', label: 'Time-blind' },
        { value: 'error-based', label: 'Error-based' },
        { value: 'stacked', label: 'Stacked' },
      ],
      'auth-bypass',
      { showIf: (v) => v.mode === 'generate' },
    ),
    dbms: select(
      'DBMS',
      [
        { value: 'mysql', label: 'MySQL / MariaDB' },
        { value: 'postgresql', label: 'PostgreSQL' },
        { value: 'mssql', label: 'MS SQL Server' },
        { value: 'sqlite', label: 'SQLite' },
        { value: 'oracle', label: 'Oracle' },
      ],
      'mysql',
      { showIf: (v) => v.mode === 'generate' || v.mode === 'cheatsheet' },
    ),
    columns: number('UNION columns', 3, {
      min: 1,
      max: 30,
      showIf: (v) => v.mode === 'generate' && v.technique === 'union',
    }),
    comment: select(
      'Comment / spaces',
      [
        { value: '--', label: '-- line comment' },
        { value: '#', label: '# line comment (MySQL)' },
        { value: '/**/', label: '/**/ space→comment (WAF)' },
      ],
      '--',
      { showIf: (v) => v.mode === 'generate' },
    ),
    urlEncode: bool('URL-encode', false, { showIf: (v) => v.mode === 'generate' }),
    randomCase: bool('Randomise case (SeLeCt)', false, { showIf: (v) => v.mode === 'generate' }),
    bfPrefix: bool('%bf quote-escape bypass', false, { showIf: (v) => v.mode === 'generate' }),
  },
  examples: [
    {
      label: 'Auth bypass (MySQL, POST)',
      input: '',
      options: {
        mode: 'generate',
        technique: 'auth-bypass',
        dbms: 'mysql',
        method: 'POST',
        param: 'username',
      },
      expect: 'sqlmap',
    },
    {
      label: 'UNION extraction (PostgreSQL, 4 columns)',
      input: '',
      options: { mode: 'generate', technique: 'union', dbms: 'postgresql', columns: 4 },
      expect: 'UNION SELECT NULL,NULL,NULL,NULL',
    },
    {
      label: 'Time-blind (MS SQL Server)',
      input: '',
      options: { mode: 'generate', technique: 'time-blind', dbms: 'mssql' },
      expect: "WAITFOR DELAY '0:0:5'",
    },
    {
      label: 'Cheatsheet (MySQL)',
      input: '',
      options: { mode: 'cheatsheet', dbms: 'mysql' },
      expect: 'information_schema',
    },
    {
      label: 'From a pasted form + SQL error',
      input:
        '<form action="/login.php" method="POST"><input name="user"></form> You have an error in your SQL syntax',
      options: { mode: 'context' },
      expect: 'MySQL',
    },
  ],
  run(input, o) {
    const opts = o as Opts;
    if (opts.mode === 'cheatsheet') return cheatsheetMode(opts);
    if (opts.mode === 'context') return contextMode(input, opts);
    return generateMode(opts);
  },
});
