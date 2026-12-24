import { describe, expect, it } from 'vitest';
import { packageKinds, parseIndexGroups, sectionPages, validateIndex } from '../src/index-groups.ts';

const readme = [
  '# Docs',
  '',
  'Intro with [a link](di/README.md) before any group.',
  '',
  '## Start here',
  '',
  '| Page | What it covers |',
  '| --- | --- |',
  '| [New](whats-new-4.0.md) | News |',
  '| [Upgrading](upgrading/4.0.md) | Breaking changes |',
  '',
  '## Core',
  '',
  '| Package | What it covers |',
  '| --- | --- |',
  '| [`@spinajs/di`](di/README.md) | Container; [typed tokens](di/16-typed-tokens.md) |',
  '| [`a`](a/README.md), [`b`](b/README.md) | Shared |',
  '| [`orm-audit`](audit/01-x.md#tables) | Audit tables |',
  '',
  '## Empty',
  '',
  'Nothing linked.',
  '',
].join('\n');

describe('parseIndexGroups', () => {
  it('reads H2 sections, packages from link targets and row descriptions', () => {
    expect(parseIndexGroups(readme)).toEqual([
      {
        label: 'Start here',
        members: [
          { kind: 'page', sourcePath: 'whats-new-4.0.md' },
          { kind: 'package', name: 'upgrading', description: 'Breaking changes' },
        ],
      },
      {
        label: 'Core',
        members: [
          { kind: 'package', name: 'di', description: 'Container; typed tokens' },
          { kind: 'package', name: 'a', description: 'Shared' },
          { kind: 'package', name: 'b', description: 'Shared' },
          { kind: 'package', name: 'audit', description: 'Audit tables' },
        ],
      },
    ]);
  });

  it('reads the Kind column for every package of a row', () => {
    const groups = parseIndexGroups(['## Data', '', '| Package | What it covers | Kind |', '| --- | --- | --- |', '| [`orm-sqlite`](orm-sqlite/README.md), [`orm-mysql`](orm-mysql/README.md) | Drivers | Driver |', ''].join('\n'));
    expect(groups[0]?.members).toEqual([
      { kind: 'package', name: 'orm-sqlite', description: 'Drivers', packageKind: 'Driver' },
      { kind: 'package', name: 'orm-mysql', description: 'Drivers', packageKind: 'Driver' },
    ]);
  });

  it('does not give a package the kind or description of a row that only mentions it', () => {
    const groups = parseIndexGroups(
      ['## Data', '', '| Package | What it covers | Kind |', '| --- | --- | --- |', '| [`orm-sql`](orm-sql/README.md) | Base for [`orm-mysql`](orm-mysql/README.md) | Core |', '| [`orm-mysql`](orm-mysql/README.md) | MySQL | Driver |', ''].join('\n'),
    );
    expect(groups[0]?.members).toEqual([
      { kind: 'package', name: 'orm-sql', description: 'Base for orm-mysql', packageKind: 'Core' },
      { kind: 'package', name: 'orm-mysql', description: undefined, packageKind: undefined },
    ]);
  });
});

it('takes the paragraph above the first link as the description of a section', () => {
  const [mail, core] = parseIndexGroups(['## Mail', '', 'Sends `mail`.', '', 'More.', '', '| Package |', '| --- |', '| [e](email/README.md) |', '', '## Core', '', '[di](di/README.md)', '', 'After it.', ''].join('\n'));
  expect(mail?.description).toBe('Sends mail.');
  expect(core?.description).toBeUndefined();
});

describe('page lists of the index', () => {
  const index = [
    '## Guides',
    '',
    '- [Deploying](manifest/deploying.md), [again](manifest/deploying.md#steps)',
    '- [Doctor](compiler/doctor.md) and [a site](https://x.dev/a.md)',
    '',
    "## What's new",
    '',
    '- [4.0](whats-new-4.0.md)',
    '',
    '## Tooling',
    '',
    '| Package | What it covers | Kind |',
    '| --- | --- | --- |',
    '| [`manifest`](manifest/README.md) | Manifest | Tooling |',
    '',
  ].join('\n');

  it('keeps the area and the kind of a package that Guides links', () => {
    expect(parseIndexGroups(index)).toEqual([{ label: 'Tooling', members: [{ kind: 'package', name: 'manifest', description: 'Manifest', packageKind: 'Tooling' }] }]);
    expect(packageKinds(index)).toEqual(new Map([['manifest', 'Tooling']]));
  });

  it('returns the pages of one section, each once', () => {
    expect(sectionPages(index, 'Guides')).toEqual(['manifest/deploying.md', 'compiler/doctor.md']);
    expect(sectionPages(index, "What's new")).toEqual(['whats-new-4.0.md']);
    expect(sectionPages(index, 'Missing')).toEqual([]);
  });
});

describe('validateIndex', () => {
  it('reports a package row without a valid kind and ignores page tables', () => {
    const readme = ['## Start here', '', '| Page | What it covers |', '| --- | --- |', '| [Tour](whats-new-4.0.md) | News |', '', '## Core', '', '| Package | What it covers | Kind |', '| --- | --- | --- |', '| [`di`](di/README.md) | DI | Core |', '| [`x`](x/README.md) | X | Plugin |', '| [`y`](y/README.md) | Y | |', ''].join('\n');
    expect(validateIndex(readme)).toEqual([
      { line: 12, rule: 'kind', message: 'unknown kind "Plugin"; use Core, Driver, Integration, Tooling, Contracts or Example' },
      { line: 13, rule: 'kind', message: 'package row has no Kind' },
    ]);
  });
});
