import { describeDocFile } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { backLink, buildSidebars, toStarlight, type Sidebar } from '../src/navigation/sidebar.ts';

const table = (...rows: string[]): string => `| Feature | What it does |\n| --- | --- |\n${rows.map((row) => `| ${row} | Text |\n`).join('')}\n`;

const SOURCES: Record<string, string> = {
  'README.md': [
    '# Home',
    '## Start here',
    '[Start](getting-started.md) [News](whats-new-4.0.md) [Tools](tooling.md) [Move](migrating/README.md) [Examples](examples/README.md) [Agents](ai-agents.md)',
    '## Guides',
    '[Deploying](manifest/deploying.md) [Checklist](manifest/checklist.md)',
    '## Core',
    '[a](grouped/README.md) [b](plain/README.md) [c](manifest/README.md) [d](compiler/README.md)',
  ].join('\n\n'),
  'ai-agents.md': '# Agents',
  'getting-started.md': '# Start',
  'not-in-index.md': '# Not in the index',
  'tooling.md': '# Tooling',
  'whats-new-4.0.md': '# News',
  'examples/README.md': '# Examples',
  'examples/10-ten.md': '# Ten',
  'examples/02-two.md': '# Two',
  'migrating/README.md': '# Migrating',
  'migrating/from-express.md': '# From Express',
  'compiler/README.md': `# \`@spinajs/compiler\`\n\n## Features\n\n${table('[Doctor](doctor.md)', '[Codes](diagnostics/README.md)')}`,
  'compiler/doctor.md': '# Doctor',
  'compiler/diagnostics/README.md': '# Codes\n\n## DI · Injection\n\n| Code |\n| --- |\n| [DI002](DI002.md) |\n| [DI001](DI001.md) |\n\n## CLI · Command\n\n| Code |\n| --- |\n| [DOCTOR](DOCTOR.md) |\n\n## Related\n\n- [Doctor](../doctor.md)\n',
  'compiler/diagnostics/DI001.md': '# DI001',
  'compiler/diagnostics/DI002.md': '# DI002',
  'compiler/diagnostics/DOCTOR.md': '# DOCTOR',
  'compiler/diagnostics/NEW001.md': '# NEW001',
  'manifest/README.md': `# \`@spinajs/manifest\`\n\n## Features\n\n${table('[Format](01-format.md)', '[Deploying](deploying.md)')}`,
  'manifest/01-format.md': '# Format',
  'manifest/checklist.md': '# Checklist',
  'manifest/deploying.md': '# Deploying',
  'grouped/README.md': [
    '# `@spinajs/grouped`\n\n## Features\n\n### Second first\n',
    table('[B, short](02-b.md)', '[Of another package](../plain/02-two.md)', '[In this page](#features)'),
    '### Rest\n',
    table('[A](01-a.md)', '[B again](02-b.md)', '[Recipes](recipes/README.md)'),
  ].join('\n'),
  'grouped/01-a.md': '# A',
  'grouped/02-b.md': '# B',
  'grouped/03-forgotten.md': '# Forgotten',
  'grouped/recipes/README.md': '# Grouped recipes',
  'grouped/recipes/01-do.md': '# Do it',
  'plain/README.md': '# `@spinajs/plain`',
  'plain/10-ten.md': '# Ten',
  'plain/02-two.md': '# Two',
  'plain/appendix.md': '# Appendix',
  'unlisted/01-only.md': '# Only',
};

const sidebars = buildSidebars(
  Object.entries(SOURCES).map(([path, markdown]) => describeDocFile(path, markdown)),
  new Map(Object.entries(SOURCES)),
);
const sidebarOf = (key: string): Sidebar => {
  const sidebar = sidebars.get(key);
  if (sidebar === undefined) throw new Error(key);
  return sidebar;
};
const titles = (key: string): [string | undefined, string[]][] => sidebarOf(key).groups.map(({ label, pages }) => [label, pages.map((page) => page.title)]);

describe('buildSidebars', () => {
  it.each([
    [
      'docs',
      [
        [undefined, ['Start', 'Agents', 'Not in the index']],
        ['Guides', ['Deploying', 'Checklist']],
        ['Migrating', ['Migrating', 'From Express']],
      ],
    ],
    ['examples', [['Examples', ['Examples', 'Two', 'Ten']]]],
    [
      'tooling',
      [
        ['Diagnostics', ['Codes', 'Doctor']],
        ['By prefix', []],
        ['More', ['NEW001']],
      ],
    ],
    ['whats-new', [[undefined, ['News']]]],
  ])('gives the tab %s its own pages, in the order of the index', (tab, expected) => {
    expect(titles(tab)).toEqual(expected);
    expect(sidebars.get(tab)?.package).toBeUndefined();
  });

  it('takes groups and order of a package from its feature tables', () => {
    expect(titles('packages/grouped')).toEqual([
      [undefined, ['@spinajs/grouped']],
      ['Second first', ['B']],
      ['Rest', ['A']],
      ['Recipes', ['Grouped recipes', 'Do it']],
      ['More', ['Forgotten']],
    ]);
    expect(sidebars.get('packages/grouped')?.package).toEqual({ name: '@spinajs/grouped', area: 'Core' });
  });

  it('orders a package without a feature table by number', () => {
    expect(titles('packages/plain')).toEqual([[undefined, ['@spinajs/plain', 'Two', 'Ten', 'Appendix']]]);
    expect(sidebars.get('packages/unlisted')).toMatchObject({ package: { name: 'unlisted', area: undefined } });
  });

  it('lists guides in their package too, but diagnostic codes only in their tab', () => {
    expect(titles('packages/manifest')).toEqual([
      [undefined, ['@spinajs/manifest', 'Format', 'Deploying']],
      ['More', ['Checklist']],
    ]);
    expect(titles('packages/compiler')).toEqual([[undefined, ['@spinajs/compiler', 'Doctor', 'Codes']]]);
  });
});

it('leads from a code to its index, from there to the tab, and from a package to all packages', () => {
  const back = (key: string, page: string): string | undefined => backLink(sidebarOf(key), page)?.url;
  expect(back('tooling', 'compiler/diagnostics/DI001.md')).toBe('/compiler/diagnostics/');
  for (const page of ['compiler/diagnostics/README.md', 'compiler/doctor.md']) expect(back('tooling', page)).toBe('/tooling/');
  expect(back('packages/plain', 'plain/README.md')).toBe('/packages/');
  expect(back('docs', 'ai-agents.md')).toBeUndefined();
});

describe('toStarlight', () => {
  it('marks the page and names it "Overview" in the list, but by its title in previous and next', () => {
    const { sidebar, pagination } = toStarlight(sidebarOf('packages/grouped'), 'grouped/02-b.md');
    expect(sidebar.slice(0, 2)).toMatchObject([
      { type: 'link', label: 'Overview', href: '/grouped/', isCurrent: false },
      { type: 'group', label: 'Second first', entries: [{ label: 'B', href: '/grouped/02-b/', isCurrent: true }], collapsed: false },
    ]);
    expect([pagination.prev?.label, pagination.next?.label]).toEqual(['@spinajs/grouped', 'A']);
  });

  it('has no previous before the first page and no next after the last one', () => {
    expect(toStarlight(sidebarOf('packages/grouped'), 'grouped/README.md').pagination.prev).toBeUndefined();
    expect(toStarlight(sidebarOf('packages/grouped'), 'grouped/03-forgotten.md').pagination.next).toBeUndefined();
    expect(toStarlight(sidebarOf('docs'), 'README.md').pagination).toEqual({ prev: undefined, next: undefined });
  });

  it('skips pages that open the sidebar of another tab', () => {
    const next = (key: string, page: string): string | undefined => toStarlight(sidebarOf(key), page).pagination.next?.label;
    expect(next('packages/manifest', 'manifest/README.md')).toBe('Format');
    expect(next('packages/manifest', 'manifest/01-format.md')).toBeUndefined();
    expect(next('packages/compiler', 'compiler/README.md')).toBeUndefined();
    expect(next('docs', 'manifest/deploying.md')).toBe('Checklist');
  });

  it('links the codes by prefix, and lists the ones of the prefix a reader is in', () => {
    const cli = { type: 'link', label: 'CLI · Command', href: '/compiler/diagnostics/#cli--command', badge: { text: '1' } };
    const prefixes = (page: string): unknown => toStarlight(sidebarOf('tooling'), page).sidebar[1];
    expect(prefixes('compiler/diagnostics/README.md')).toMatchObject({ entries: [{ type: 'link', label: 'DI · Injection', badge: { text: '2' } }, cli] });
    expect(prefixes('compiler/diagnostics/DI002.md')).toMatchObject({ entries: [{ type: 'group', label: 'DI · Injection', badge: { text: '2' }, entries: [{ label: 'DI002', isCurrent: true }, { label: 'DI001' }] }, cli] });
  });

  it('leads through the codes in the order of their index', () => {
    expect(sidebarOf('tooling').order.map(({ title }) => title)).toEqual(['Tooling', 'Codes', 'Doctor', 'DI002', 'DI001', 'DOCTOR', 'NEW001']);
  });
});
