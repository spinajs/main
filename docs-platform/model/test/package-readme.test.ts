import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readDocSources } from '../src/build-index.ts';
import { listPackageFolders } from '../src/files.ts';
import { packageReadmeProblems, parseFeatureGroups, validatePackageReadme } from '../src/package-readme.ts';
import { READMES_NOT_IN_NEW_SHAPE } from '../src/readmes-not-in-new-shape.ts';

const readme = (...lines: string[]) => ({ sourcePath: 'di/README.md', markdown: ['# `@spinajs/di`', '', ...lines, ''].join('\n') });
const HEADER = ['| Feature | What it does |', '| --- | --- |'];

describe('parseFeatureGroups', () => {
  it('reads one group per ### heading with target, name, text and line of each row', () => {
    const groups = parseFeatureGroups(
      readme('## Features', '', '### Guide', '', ...HEADER, '| [Register `X`](01-a.md) | `DI.register()`, keys |', '| [Recipes](recipes/README.md) | Guides |', '', '### More', '', ...HEADER, '| [Runtime](#runtime) | Below |', '| Plain | No link |', '', '## Quick start', '', '| Not | a feature |', '| --- | --- |', '| [x](02-b.md) | y |'),
    );
    expect(groups).toEqual([
      {
        label: 'Guide',
        rows: [
          { target: { kind: 'doc', sourcePath: 'di/01-a.md', anchor: undefined }, name: 'Register X', text: 'DI.register(), keys', line: 9 },
          { target: { kind: 'doc', sourcePath: 'di/recipes/README.md', anchor: undefined }, name: 'Recipes', text: 'Guides', line: 10 },
        ],
      },
      {
        label: 'More',
        rows: [
          { target: { kind: 'anchor', anchor: 'runtime' }, name: 'Runtime', text: 'Below', line: 16 },
          { target: undefined, name: 'Plain', text: 'No link', line: 17 },
        ],
      },
    ]);
  });

  it('gives a plain table one group without a name, and no groups without the section', () => {
    expect(parseFeatureGroups(readme('## Features', '', ...HEADER, '| [A](01-a.md) | a |'))).toMatchObject([{ label: undefined, rows: [{ name: 'A' }] }]);
    expect(parseFeatureGroups(readme('## Pages', '', ...HEADER, '| [A](01-a.md) | a |'))).toEqual([]);
  });
});

describe('validatePackageReadme', () => {
  const pages = ['di/01-a.md', 'di/recipes/README.md', 'di/recipes/01-x.md'];
  const rows = ['| [A](01-a.md) | a |', '| [Recipes](recipes/README.md) | Guides |'];

  it('accepts the shape of the plan, and a README without the optional sections', () => {
    const full = readme('Lead.', '', '## Install', '', '## Features', '', ...HEADER, ...rows, '', '## Quick start', '', '## Not in this package', '', '## At a glance', '', '## Related packages');
    expect(validatePackageReadme(full, pages)).toEqual([]);
    expect(validatePackageReadme(readme('Lead.', '', '## What is sent', '', '## Related packages'), pages)).toEqual([]);
  });

  it('reports a section that stands after a later one', () => {
    const markdown = readme('## Features', '', ...HEADER, ...rows, '', '## Recipes', '', '## Quick start', '', '## Related packages', '', '## Exports');
    expect(validatePackageReadme(markdown, pages)).toEqual([
      { line: 12, rule: 'section-order', message: '"Quick start" must come before "Recipes"; remove "Recipes" when "Features" has a row for it' },
      { line: 16, rule: 'section-order', message: '"Exports" must come before "Related packages"' },
    ]);
  });

  it('reports the old name of the last section', () => {
    expect(validatePackageReadme(readme('## Quick start', '', '## Related'), [])).toEqual([{ line: 5, rule: 'section-order', message: 'rename "Related" to "Related packages"' }]);
  });

  it('reports a missing table, other columns and a second table in one group', () => {
    expect(validatePackageReadme(readme('## Features', '', 'Text.'), [])).toEqual([
      { line: 3, rule: 'feature-table', message: '"Features" has no table with the columns Feature | What it does' },
    ]);
    expect(validatePackageReadme(readme('## Features', '', '| Page | Content |', '| --- | --- |', '| [A](01-a.md) | a |', '', 'Label:', '', ...HEADER, '| B | b |'), [])).toEqual([
      { line: 5, rule: 'feature-table', message: 'the columns are Page | Content; use Feature | What it does, or move the table out of "Features"' },
      { line: 11, rule: 'feature-table', message: 'second table in one group; put a ### heading above it' },
    ]);
  });

  it('counts the rendered characters of card texts and of the lead, below a status line', () => {
    const cards = (length: number) => readme('## Features', '', ...HEADER, `| A | \`${'x'.repeat(length)}\` |`);
    expect(validatePackageReadme(cards(90), [])).toEqual([]);
    expect(validatePackageReadme(cards(91), [])).toEqual([{ line: 7, rule: 'card-text', message: 'the text of "A" has 91 characters; use at most 90' }]);
    const lead = (length: number) => readme('Status: Experimental', '', 'x'.repeat(length), '', 'y'.repeat(500));
    expect(validatePackageReadme(lead(400), [])).toEqual([]);
    expect(validatePackageReadme(lead(401), [])).toEqual([{ line: 5, rule: 'lead', message: 'the first paragraph has 401 characters; use at most 400' }]);
  });

  it('wants each page of the folder and the README of each subfolder in one row', () => {
    const markdown = readme('## Features', '', ...HEADER, '| [A](01-a.md) | a |', '| [A again](01-a.md#x) | a |', '| [Other package](../http/README.md) | b |');
    expect(validatePackageReadme(markdown, pages)).toEqual([
      { line: 3, rule: 'pages', message: 'no row links docs/di/recipes/README.md' },
      { line: 8, rule: 'pages', message: 'docs/di/01-a.md is linked by an earlier row' },
    ]);
  });
});

describe('packageReadmeProblems', () => {
  it('checks the overview page of packages that are not listed', () => {
    const markdown = '# X\n\n## Quick start\n\n## Install\n';
    const files = ['alpha/README.md', 'alpha/recipes/README.md', 'beta/README.md', 'examples/README.md', 'README.md'].map((sourcePath) => ({ sourcePath, markdown }));
    const problems = packageReadmeProblems(files, (folder) => folder !== 'examples' && folder !== 'general', ['beta']);
    expect(problems).toEqual([{ sourcePath: 'alpha/README.md', line: 5, rule: 'section-order', message: '"Install" must come before "Quick start"' }]);
  });
});

describe('READMES_NOT_IN_NEW_SHAPE', () => {
  it('names exactly the package READMEs of this repository that break a rule', { timeout: 30_000 }, async () => {
    const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
    const [pages, folders] = await Promise.all([readDocSources(repoRoot), listPackageFolders(repoRoot)]);
    const broken = new Set(packageReadmeProblems(pages, (folder) => folders.has(folder), []).map((problem) => problem.sourcePath.split('/')[0]));
    expect({
      finishedButListed: READMES_NOT_IN_NEW_SHAPE.filter((name) => !broken.has(name)),
      brokenButNotListed: [...broken].filter((name) => name === undefined || !READMES_NOT_IN_NEW_SHAPE.includes(name)),
    }).toEqual({ finishedButListed: [], brokenButNotListed: [] });
  });
});
