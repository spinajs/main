import { routeOf } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { buildLinkIndex, formatLinkProblems, rewriteLinks, type LinkTargets } from '../src/content/links.ts';

const pages = [
  { ...routeOf('di/01-a.md'), markdown: '# A\n\n## How it works\n' },
  { ...routeOf('di/README.md'), markdown: '# Di\n' },
  { ...routeOf('upgrading/4.0.md'), markdown: '# Up\n\n## Breaking changes\n' },
];
const index = buildLinkIndex(pages);
const site: LinkTargets = {
  pageBase: '',
  repoBlobBase: 'https://github.com/o/r/blob/abc/',
  repoRawBase: 'https://github.com/o/r/raw/abc/',
  repoPathExists: (path) => path === 'packages/di/src/a.ts',
};

describe('rewriteLinks', () => {
  it('rewrites doc links to site URLs and keeps anchors', () => {
    const out = rewriteLinks({ sourcePath: 'di/01-a.md', markdown: 'See [r](README.md), [u](../upgrading/4.0.md#breaking-changes).' }, index, site);
    expect(out).toEqual({ markdown: 'See [r](/di/), [u](/upgrading/4.0/#breaking-changes).', problems: [] });
  });

  it('leaves same-page anchors and external links untouched on the site', () => {
    const markdown = '[h](#how-it-works) [x](https://x.dev/a.md)';
    expect(rewriteLinks({ sourcePath: 'di/01-a.md', markdown }, index, site).markdown).toBe(markdown);
  });

  it('makes every page link absolute for llms bodies', () => {
    const out = rewriteLinks({ sourcePath: 'di/01-a.md', markdown: '[h](#how-it-works) [r](README.md)' }, index, { ...site, pageBase: 'https://docs.test' });
    expect(out.markdown).toBe('[h](https://docs.test/di/01-a/#how-it-works) [r](https://docs.test/di/)');
  });

  it('points links that leave docs/ at GitHub permalinks', () => {
    const out = rewriteLinks({ sourcePath: 'di/01-a.md', markdown: '[s](../../packages/di/src/a.ts#L1-L2)' }, index, site);
    expect(out.markdown).toBe('[s](https://github.com/o/r/blob/abc/packages/di/src/a.ts#L1-L2)');
  });

  it('reports every broken target with file, line and reason', () => {
    const markdown = '# A\n\n[m](missing.md)\n[h](README.md#nope)\n[p](../superpowers/plans/p.md)\n[g](../../packages/gone.ts)\n[s](#nope)\n';
    const { problems } = rewriteLinks({ sourcePath: 'di/01-a.md', markdown }, index, site);
    expect(problems.map((problem) => [problem.line, problem.reason])).toEqual([
      [3, 'docs/di/missing.md is not a published page'],
      [4, 'no heading #nope in docs/di/README.md'],
      [5, 'docs/superpowers/plans/p.md is not a published page'],
      [6, 'packages/gone.ts is not tracked in the repository'],
      [7, 'no heading #nope in this page'],
    ]);
    expect(formatLinkProblems(problems)).toContain('docs/di/01-a.md:3  missing.md  docs/di/missing.md is not a published page');
  });
});
