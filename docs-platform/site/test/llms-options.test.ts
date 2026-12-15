import { describeDocFile } from '@docs-platform/model/content-rules';
import { parseIndexGroups } from '@docs-platform/model/index-groups';
import { describe, expect, it } from 'vitest';
import { packageSets } from '../src/llms/options.ts';

const page = (sourcePath: string) => describeDocFile(sourcePath, '# T\n');

describe('packageSets', () => {
  it('makes one set per package with exact ids and the index description', () => {
    const pages = [page('README.md'), page('di/README.md'), page('di/02-b.md'), page('di/01-a.md'), page('cli/README.md')];
    const sets = packageSets(pages, [{ label: 'Core', members: [{ kind: 'package', name: 'di', description: 'Container', packageKind: undefined }] }]);
    expect(sets).toEqual([
      { label: 'cli', paths: ['cli'] },
      { label: 'di', paths: ['di', 'di/01-a', 'di/02-b'], description: 'Container' },
      { label: 'general', paths: ['index'] },
    ]);
  });

  it('starts a package set description with the package kind', () => {
    const pages = [describeDocFile('alpha/README.md', '# `alpha`\n')];
    const groups = parseIndexGroups('## Core\n\n| Package | What it covers | Kind |\n| --- | --- | --- |\n| [`alpha`](alpha/README.md) | The alpha package | Core |\n');
    expect(packageSets(pages, groups)).toEqual([{ label: 'alpha', paths: ['alpha'], description: 'Core. The alpha package' }]);
  });
});
