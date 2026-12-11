import { defineTool, number, select, text, toggle } from '../../core/define';
import type { Output } from '../../core/types';
import { toolT } from '../../i18n/tool-text';
import {
  buildBookmarklet,
  buildPayloads,
  buildSnippet,
  type Dbms,
  parseRequest,
  type Quote,
  type SnippetInput,
  sqlmapCommand,
  type Technique,
} from './_sqli';

const T = toolT('sqli-blind');

function readInput(input: string): Output[] {
  const r = parseRequest(input);
  const notes: Output[] = [];
  if (r.url) notes.push({ type: 'note', level: 'info', text: T('note.parsedUrl', { url: r.url }) });
  if (r.fields.length) {
    notes.push({
      type: 'note',
      level: 'info',
      text: T('note.parsedFields', { fields: r.fields.join(', ') }),
    });
  }
  return notes;
}

function fields(input: string, userField: string, injectField: string) {
  const r = parseRequest(input);
  return {
    url: r.url ?? '',
    userField: r.fields[0] ?? userField,
    injectField: r.fields[1] ?? r.fields[0] ?? injectField,
  };
}

function corsNote(): Output {
  return { type: 'note', level: 'info', text: T('note.cors') };
}

function payloadMode(input: string, s: SnippetInput): Output[] {
  const rows = buildPayloads(s).map((p, i) => [i + 1, p.payload, T(`p.${p.purpose}`, p.params)]);
  return [
    ...readInput(input),
    {
      type: 'note',
      level: 'info',
      text: T('label.payloads', { dbms: s.dbms, technique: T(`tech.${s.technique}`) }),
    },
    { type: 'table', columns: [T('col.num'), T('col.payload'), T('col.purpose')], rows },
    { type: 'note', level: 'warn', text: T('note.quote') },
    corsNote(),
    {
      type: 'actions',
      actions: [{ label: T('action.snippet'), options: { mode: 'snippet' } }],
    },
    { type: 'note', level: 'warn', text: T('note.authorized') },
  ];
}

function snippetMode(input: string, s: SnippetInput): Output[] {
  const snippet = buildSnippet(s);
  return [
    ...readInput(input),
    corsNote(),
    { type: 'text', label: T('label.snippet'), value: snippet },
    { type: 'note', level: 'info', text: T('note.snippet') },
    { type: 'text', label: T('label.bookmarklet'), value: buildBookmarklet(snippet) },
    { type: 'note', level: 'info', text: T('note.bookmarklet') },
    { type: 'text', label: T('label.sqlmap'), value: sqlmapCommand(s) },
    { type: 'note', level: 'info', text: T('note.sqlmapNot') },
    { type: 'note', level: 'warn', text: T('note.authorized') },
  ];
}

function helpMode(s: SnippetInput): Output[] {
  const steps = [1, 2, 3, 4, 5, 6].map((n) => `${n}. ${T(`help.step${n}`)}`).join('\n');
  return [
    { type: 'text', label: T('help.stepsTitle'), value: steps },
    { type: 'text', label: T('help.corsTitle'), value: T('help.cors') },
    { type: 'text', label: T('label.sqlmap'), value: sqlmapCommand(s) },
    { type: 'note', level: 'info', text: T('note.sqlmapNot') },
    { type: 'note', level: 'warn', text: T('note.authorized') },
  ];
}

export default defineTool({
  id: 'sqli-blind',
  name: 'Blind SQLi assistant',
  category: 'forensics',
  description:
    'Build boolean- and time-based blind SQL injection payloads per DBMS, and a ready-to-paste console script or bookmarklet that extracts a value character by character on the target page.',
  tags: [
    'sql',
    'sqli',
    'injection',
    'blind',
    'boolean',
    'time-based',
    'sqlmap',
    'sqlite',
    'mysql',
    'postgresql',
    'bookmarklet',
    'authentication',
    'aveugle',
  ],
  input: 'text',
  live: false,
  placeholder: 'Optional: paste the login URL, a "Copy as cURL" line, or leave empty',
  options: {
    mode: select(
      'Mode',
      [
        { value: 'payloads', label: 'Payloads' },
        { value: 'snippet', label: 'Browser script' },
        { value: 'help', label: 'Help' },
      ],
      'payloads',
      { segmented: true },
    ),
    dbms: select(
      'Database',
      [
        { value: 'sqlite', label: 'SQLite' },
        { value: 'mysql', label: 'MySQL / MariaDB' },
        { value: 'postgres', label: 'PostgreSQL' },
      ],
      'sqlite',
    ),
    technique: toggle('Technique', [
      { value: 'boolean', label: 'Boolean (true/false reply)' },
      { value: 'time', label: 'Time (delay)' },
    ]),
    quote: toggle(
      'String closure',
      [
        { value: 'single', label: "' single" },
        { value: 'double', label: '" double' },
        { value: 'none', label: 'none (numeric)' },
      ],
      'single',
    ),
    row: text('Target row', "username='admin'", {
      hint: 'Condition that selects the row to read. Leave empty to not filter.',
    }),
    column: text('Column to read', 'password'),
    oracle: text('True-response text', 'Welcome back', {
      hint: 'Text present only on a TRUE answer. Used by the boolean script.',
      showIf: (v) => v.mode !== 'payloads' || v.technique === 'boolean',
    }),
    userField: text('Other POST field', 'username', {
      hint: 'A field the form also sends; the script fills it with a dummy value.',
      showIf: (v) => v.mode !== 'payloads',
    }),
    injectField: text('Field to inject', 'password', { showIf: (v) => v.mode !== 'payloads' }),
    delay: number('Delay (s)', 3, { min: 1, max: 10, showIf: (v) => v.technique === 'time' }),
    maxLen: number('Max length to probe', 40, {
      min: 1,
      max: 256,
      showIf: (v) => v.mode !== 'payloads',
    }),
  },
  examples: [
    {
      label: 'SQLite boolean payloads',
      input: 'http://challenge/ch10/',
      options: { mode: 'payloads', dbms: 'sqlite', technique: 'boolean' },
      expect: 'unicode',
    },
    {
      label: 'MySQL boolean payloads',
      input: 'http://challenge/login',
      options: { mode: 'payloads', dbms: 'mysql', technique: 'boolean' },
      expect: 'ascii',
    },
    {
      label: 'PostgreSQL time-based payloads',
      input: 'http://challenge/login',
      options: { mode: 'payloads', dbms: 'postgres', technique: 'time' },
      expect: 'pg_sleep',
    },
    {
      label: 'Console script for SQLite',
      input: 'http://challenge/ch10/',
      options: { mode: 'snippet', dbms: 'sqlite', technique: 'boolean' },
      expect: 'RESULT =',
    },
    {
      label: 'Equivalent sqlmap command',
      input: 'x',
      options: { mode: 'help' },
      expect: 'sqlmap',
    },
  ],
  run(input, o) {
    const f = fields(input, o.userField, o.injectField);
    const s: SnippetInput = {
      dbms: o.dbms as Dbms,
      technique: o.technique as Technique,
      quote: o.quote as Quote,
      row: o.row,
      column: o.column,
      delay: o.delay,
      url: f.url,
      userField: f.userField,
      injectField: f.injectField,
      oracle: o.oracle,
      maxLen: o.maxLen,
    };
    switch (o.mode) {
      case 'payloads':
        return payloadMode(input, s);
      case 'snippet':
        return snippetMode(input, s);
      case 'help':
        return helpMode(s);
    }
  },
});
