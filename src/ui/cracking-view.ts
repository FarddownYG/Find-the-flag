/**
 * The "scripts de hack" page: an in-app index of the password-recovery tools, grouped by family.
 * Each row links to a tool that already ships and spells out what it extracts, cracks in-browser,
 * and exports (the exact hashcat/John command + a hash file) for an offline GPU run. Data lives in
 * src/cracking/data.ts; this view only lays it out with the shared `h()` builder and design tokens.
 */
import { t } from '../i18n';
import { CRACKING_GROUPS, type CrackingTool } from '../cracking/data';
import { getTool } from '../core/registry';
import { toolName } from '../i18n/tool-text';
import { h } from './dom';

const text = (id: string, key: string, fallback: string): string => {
  const full = `ui.cracking.item.${id}.${key}`;
  const got = t(full);
  return got === full ? fallback : got;
};

const groupTitle = (id: string, fallback: string): string => {
  const full = `ui.cracking.group.${id}`;
  const got = t(full);
  return got === full ? fallback : got;
};

function row(ct: CrackingTool): HTMLElement {
  const tool = getTool(ct.tool);
  const name = tool ? toolName(tool) : ct.tool;
  const cells: HTMLElement[] = [
    h('td', { class: 'crk-tool' }, h('a', { href: `#/tool/${ct.tool}` }, name)),
    h('td', null, text(ct.tool, 'input', ct.input)),
    h('td', null, text(ct.tool, 'extracts', ct.extracts)),
    h(
      'td',
      null,
      ct.cracks ? text(ct.tool, 'cracks', ct.cracks) : h('span', { class: 'crk-dash' }, '—'),
    ),
    h(
      'td',
      { class: 'crk-exports' },
      ct.exports ? text(ct.tool, 'exports', ct.exports) : h('span', { class: 'crk-dash' }, '—'),
    ),
  ];
  return h('tr', { class: 'crk-row' }, ...cells);
}

export function renderCracking(main: HTMLElement): void {
  const steps = h(
    'ol',
    { class: 'crk-steps' },
    h('li', null, t('ui.cracking.step.extract')),
    h('li', null, t('ui.cracking.step.identify')),
    h('li', null, t('ui.cracking.step.crack')),
    h('li', null, t('ui.cracking.step.export')),
  );

  const groups = CRACKING_GROUPS.map((g) =>
    h(
      'section',
      { class: 'crk-group' },
      h('h2', null, groupTitle(g.id, g.title)),
      h(
        'div',
        { class: 'crk-table-wrap' },
        h(
          'table',
          { class: 'crk-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', null, t('ui.cracking.col.tool')),
              h('th', null, t('ui.cracking.col.input')),
              h('th', null, t('ui.cracking.col.extracts')),
              h('th', null, t('ui.cracking.col.cracks')),
              h('th', null, t('ui.cracking.col.exports')),
            ),
          ),
          h('tbody', null, ...g.tools.map(row)),
        ),
      ),
    ),
  );

  main.append(
    h(
      'section',
      { class: 'cracking' },
      h('h1', { class: 'crk-title' }, t('ui.cracking.title')),
      h('p', { class: 'crk-lede' }, t('ui.cracking.lede')),
      steps,
      h('p', { class: 'crk-note' }, t('ui.cracking.weakNote')),
      ...groups,
      h('p', { class: 'crk-foot fine' }, t('ui.cracking.foot')),
    ),
  );
}
