import GithubSlugger from 'github-slugger';
import { describe, expect, it } from 'vitest';
import { describeDocFile, headingSlugs, routeOf, slugifyHeading } from '../src/content-rules.ts';

describe('routeOf', () => {
  it('keeps number prefixes in ids and URLs', () => {
    expect(routeOf('di/01-registering-services.md')).toEqual({
      sourcePath: 'di/01-registering-services.md',
      id: 'di/01-registering-services',
      url: '/di/01-registering-services/',
      rawUrl: '/di/01-registering-services.md',
      package: 'di',
    });
  });

  it('maps README.md to its folder and the root README to the docs home', () => {
    expect(routeOf('di/README.md')).toMatchObject({ id: 'di', url: '/di/', rawUrl: '/di/README.md', package: 'di' });
    expect(routeOf('README.md')).toMatchObject({ id: 'docs', url: '/docs/', rawUrl: '/README.md', package: 'general' });
    expect(routeOf('a/b/README.md')).toMatchObject({ id: 'a/b', url: '/a/b/', package: 'a' });
  });

  it('keeps dots in file names', () => {
    expect(routeOf('upgrading/4.0.md')).toMatchObject({ id: 'upgrading/4.0', url: '/upgrading/4.0/', package: 'upgrading' });
    expect(routeOf('whats-new-4.0.md')).toMatchObject({ id: 'whats-new-4.0', url: '/whats-new-4.0/', package: 'general' });
  });

  it('rejects paths that are not Markdown files relative to docs/', () => {
    expect(() => routeOf('../x.md')).toThrow();
    expect(() => routeOf('/x.md')).toThrow();
    expect(() => routeOf('di/x.txt')).toThrow();
  });
});

describe('describeDocFile', () => {
  it('takes the title from the first ATX H1 as plain text', () => {
    expect(describeDocFile('di/README.md', '# `@spinajs/di`\n\nText.\n').title).toBe('@spinajs/di');
  });

  it('ignores headings inside code fences and finds a later ATX H1', () => {
    expect(describeDocFile('di/02-x.md', '```md\n# not a title\n```\n\nIntro.\n\n# Real title\n').title).toBe('Real title');
  });

  it('does not take a setext heading as the title', () => {
    expect(describeDocFile('di/02-resolving.md', 'Resolving\n=========\n').title).toBe('resolving');
  });

  it('falls back to the file name without its number prefix, or the folder name for a README', () => {
    expect(describeDocFile('di/03-no-title.md', 'Text only.\n').title).toBe('no-title');
    expect(describeDocFile('upgrading/4.0.md', '').title).toBe('4.0');
    expect(describeDocFile('di/README.md', 'Text only.\n').title).toBe('di');
    expect(describeDocFile('README.md', '').title).toBe('Home');
  });
});

describe('heading slugs', () => {
  it('slugs like GitHub, counting the H1 when a later heading repeats it', () => {
    expect(headingSlugs('# Configuration\n\n## Configuration\n\n## Details\n')).toEqual(['configuration', 'configuration-1', 'details']);
  });

  it('uses the plain text of inline code and keeps double hyphens', () => {
    expect(headingSlugs('## The `foo()` option\n\n## a--b\n')).toEqual(['the-foo-option', 'a--b']);
  });

  it('slugifyHeading shares the slugger state', () => {
    const slugger = new GithubSlugger();
    expect(slugifyHeading('How it works', slugger)).toBe('how-it-works');
    expect(slugifyHeading('How it works', slugger)).toBe('how-it-works-1');
  });
});
