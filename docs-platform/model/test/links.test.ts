import { describe, expect, it } from 'vitest';
import { collectLinks, resolveDocLink } from '../src/content-rules.ts';

function destinations(markdown: string): string[] {
  return collectLinks(markdown).map((link) => (link.urlRange === undefined ? '<missing>' : markdown.slice(...link.urlRange)));
}

describe('collectLinks', () => {
  it('returns the exact source range of inline link destinations', () => {
    const markdown = 'See [a](x.md#y) and [b](<../c d.md> "t").\n';
    expect(destinations(markdown)).toEqual(['x.md#y', '../c d.md']);
  });

  it('finds links inside table cells and reports their line', () => {
    const markdown = '# T\n\n| A | B |\n| --- | --- |\n| [`x`](x/README.md) | y |\n';
    expect(collectLinks(markdown)).toMatchObject([{ kind: 'link', url: 'x/README.md', line: 5 }]);
    expect(destinations(markdown)).toEqual(['x/README.md']);
  });

  it('skips code spans and fenced code', () => {
    expect(collectLinks('`[a](x.md)`\n\n```md\n[b](y.md)\n```\n')).toEqual([]);
  });

  it('covers images and reference definitions', () => {
    const markdown = '![d](img/a.png)\n\n[ref]\n\n[ref]: ./x.md "title"\n';
    expect(collectLinks(markdown).map((link) => link.kind)).toEqual(['image', 'definition']);
    expect(destinations(markdown)).toEqual(['img/a.png', './x.md']);
  });

  it('keeps percent-encoded destinations as written', () => {
    expect(destinations('[a](my%20file.md)\n')).toEqual(['my%20file.md']);
  });
});

describe('resolveDocLink', () => {
  it('resolves sibling and parent links with their anchor', () => {
    expect(resolveDocLink('di/01-a.md', '09-b.md#x')).toEqual({ kind: 'doc', sourcePath: 'di/09-b.md', anchor: 'x' });
    expect(resolveDocLink('di/01-a.md', '../cli/README.md')).toEqual({ kind: 'doc', sourcePath: 'cli/README.md', anchor: undefined });
    expect(resolveDocLink('README.md', 'upgrading/4.0.md')).toEqual({ kind: 'doc', sourcePath: 'upgrading/4.0.md', anchor: undefined });
  });

  it('treats a bare fragment as a link into the same page', () => {
    expect(resolveDocLink('di/01-a.md', '#how-it-works')).toEqual({ kind: 'anchor', anchor: 'how-it-works' });
  });

  it('leaves absolute and scheme links alone', () => {
    expect(resolveDocLink('di/a.md', 'https://x.dev/a.md')).toEqual({ kind: 'external' });
    expect(resolveDocLink('di/a.md', 'mailto:a@b.c')).toEqual({ kind: 'external' });
    expect(resolveDocLink('di/a.md', '/abs/path')).toEqual({ kind: 'external' });
  });

  it('maps links that leave docs/ to repository paths', () => {
    expect(resolveDocLink('authz/a.md', '../../packages/authz/src/x.ts#L1-L2')).toEqual({ kind: 'repo', repoPath: 'packages/authz/src/x.ts', fragment: 'L1-L2' });
    expect(resolveDocLink('audit/a.md', '../../packages/audit/README.md')).toEqual({ kind: 'repo', repoPath: 'packages/audit/README.md', fragment: undefined });
  });

  it('reports links that leave the repository or are empty', () => {
    expect(resolveDocLink('README.md', '../../x')).toEqual({ kind: 'invalid', reason: 'leaves the repository' });
    expect(resolveDocLink('README.md', '')).toEqual({ kind: 'invalid', reason: 'empty link' });
  });

  it('still resolves links to private folders so the site can reject them', () => {
    expect(resolveDocLink('di/a.md', '../superpowers/plans/p.md')).toEqual({ kind: 'doc', sourcePath: 'superpowers/plans/p.md', anchor: undefined });
  });
});
