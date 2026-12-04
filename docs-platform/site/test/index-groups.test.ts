import { describe, expect, it } from 'vitest';
import { parseIndexGroups } from '../src/navigation/index-groups.ts';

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
});
