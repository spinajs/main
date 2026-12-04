import { describe, expect, it } from 'vitest';
import { headingSlugs } from '../src/content-rules.ts';
import { normalizeNewlines, parseSections } from '../src/markdown-sections.ts';

const PAGE = [
  '# Registering services',
  '',
  'Intro text.',
  '',
  '## How it works',
  '',
  'Body with `code`.',
  '',
  '```ts sample',
  '# not a heading',
  'DI.register(A).as(B);',
  '```',
  '',
  '### Keys are names',
  '',
  'Nested.',
  '',
  '## `IBind` methods',
  '',
  '## Example',
  '',
  'One.',
  '',
  '## Example',
  '',
  'Two. See [Lifetimes](04-lifetimes.md#singleton) and [site](https://example.com).',
  '',
].join('\n');

describe('parseSections', () => {
  it('partitions the page so section markdown concatenates back to the page', () => {
    const { sections } = parseSections(PAGE);
    expect(sections.map((section) => section.markdown).join('')).toBe(PAGE);
  });

  it('slugs headings with github-slugger rules, duplicates included', () => {
    const { sections } = parseSections(PAGE);
    expect(sections.map((section) => section.slug)).toEqual([
      'registering-services',
      'how-it-works',
      'keys-are-names',
      'ibind-methods',
      'example',
      'example-1',
    ]);
  });

  it('uses the same slugs as headingSlugs, the H1 counted', () => {
    const page = '# Example\n\n## Example\n\n## Example\n';
    expect(parseSections(page).sections.map((section) => section.slug)).toEqual(headingSlugs(page));
    expect(headingSlugs(page)).toEqual(['example', 'example-1', 'example-2']);
  });

  it('records heading text, depth and parent slug', () => {
    const { sections } = parseSections(PAGE);
    expect(sections.find((section) => section.slug === 'keys-are-names')).toMatchObject({
      heading: 'Keys are names',
      depth: 3,
      parentSlug: 'how-it-works',
    });
    expect(sections.find((section) => section.slug === 'ibind-methods')?.heading).toBe('IBind methods');
    expect(sections.find((section) => section.slug === 'how-it-works')?.parentSlug).toBe('registering-services');
    expect(sections[0]?.parentSlug).toBeUndefined();
  });

  it('ignores heading-like lines inside fenced code and records the block', () => {
    const { codeBlocks, sections } = parseSections(PAGE);
    expect(sections.some((section) => section.heading === 'not a heading')).toBe(false);
    expect(codeBlocks).toEqual([{ lang: 'ts', code: '# not a heading\nDI.register(A).as(B);', sectionSlug: 'how-it-works' }]);
  });

  it('collects link urls in document order', () => {
    expect(parseSections(PAGE).linkUrls).toEqual(['04-lifetimes.md#singleton', 'https://example.com']);
  });

  it('keeps a preamble before the first heading as a depth 0 section', () => {
    const { sections } = parseSections('Lead paragraph.\n\n# Title\n\nText.\n');
    expect(sections[0]).toEqual({ slug: '', heading: '', depth: 0, markdown: 'Lead paragraph.\n\n' });
    expect(sections[1]).toMatchObject({ slug: 'title', depth: 1, markdown: '# Title\n\nText.\n' });
    expect(sections[1]?.parentSlug).toBeUndefined();
  });

  it('folds whitespace before the first heading into the first section', () => {
    const { sections } = parseSections('\n\n# Title\n');
    expect(sections).toEqual([{ slug: 'title', heading: 'Title', depth: 1, markdown: '\n\n# Title\n' }]);
  });

  it('treats a page without headings as one section', () => {
    expect(parseSections('Just text.\n').sections).toEqual([{ slug: '', heading: '', depth: 0, markdown: 'Just text.\n' }]);
  });

  it('keeps the source of every depth 1 heading as the title source', () => {
    expect(parseSections('Lead.\n\nTitle\n===\n\n## Sub\n\n> # Quoted *title*\n').titleSource).toBe('Title\n===\n\n# Quoted *title*');
    expect(parseSections('## Only\n').titleSource).toBe('');
  });

  it('normalizes CRLF and CR line endings', () => {
    expect(normalizeNewlines('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});
