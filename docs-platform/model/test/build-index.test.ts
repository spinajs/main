import { describe, expect, it } from 'vitest';
import { buildDocsIndex, type BuildIndexInput, type DocsIndex, type IndexPage } from '../src/build-index.ts';
import { describeDocFile } from '../src/content-rules.ts';

const files = [
  { sourcePath: 'README.md', markdown: '# SpinaJS documentation\n\n- [DI](di/README.md)\n' },
  { sourcePath: 'di/README.md', markdown: '# DI container\n\nSee [Registering](01-registering-services.md#how-it-works).\n' },
  {
    sourcePath: 'di/01-registering-services.md',
    markdown:
      '# Registering services\r\n\r\n## How it works\r\n\r\nText [back](README.md) [again](README.md) [out](../../packages/di/README.md) [here](#how-it-works).\r\n',
  },
  { sourcePath: 'upgrading/4.0.md', markdown: '# Upgrading to 4.0\n\nBody.\n' },
];

const input: BuildIndexInput = {
  files,
  commit: 'abc123',
  siteOrigin: 'https://docs.example.com/',
  generatedAt: '2026-01-01T00:00:00.000Z',
};

function page(index: DocsIndex, id: string): IndexPage {
  const found = index.pages.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`page ${id} missing`);
  return found;
}

describe('buildDocsIndex', () => {
  it('describes pages with contract ids and urls, sorted by id', () => {
    const index = buildDocsIndex(input);
    expect(index.pages.map((p) => [p.id, p.url, p.rawUrl, p.package])).toEqual([
      ['di', '/di/', '/di/README.md', 'di'],
      ['di/01-registering-services', '/di/01-registering-services/', '/di/01-registering-services.md', 'di'],
      ['docs', '/docs/', '/README.md', 'general'],
      ['upgrading/4.0', '/upgrading/4.0/', '/upgrading/4.0.md', 'upgrading'],
    ]);
  });

  it('keeps the header fields and trims the origin', () => {
    expect(buildDocsIndex(input)).toMatchObject({
      version: 1,
      commit: 'abc123',
      generatedAt: '2026-01-01T00:00:00.000Z',
      siteOrigin: 'https://docs.example.com',
    });
  });

  it('stores LF markdown and sections that partition it', () => {
    const registering = page(buildDocsIndex(input), 'di/01-registering-services');
    expect(registering.markdown).not.toContain('\r');
    expect(registering.sections.map((section) => section.markdown).join('')).toBe(registering.markdown);
  });

  it('resolves internal links to page ids, dropping duplicates and links outside docs', () => {
    const index = buildDocsIndex(input);
    expect(page(index, 'di/01-registering-services').links).toEqual([
      { targetId: 'di' },
      { targetId: 'di/01-registering-services', anchor: 'how-it-works' },
    ]);
    expect(page(index, 'di').links).toEqual([{ targetId: 'di/01-registering-services', anchor: 'how-it-works' }]);
    expect(page(index, 'docs').links).toEqual([{ targetId: 'di' }]);
  });

  it('summarizes packages with their landing page', () => {
    const index = buildDocsIndex(input);
    expect(index.packages).toEqual([
      { package: 'di', title: page(index, 'di').title, url: '/di/', pageCount: 2 },
      { package: 'general', title: page(index, 'docs').title, url: '/docs/', pageCount: 1 },
      { package: 'upgrading', title: 'upgrading', url: '/upgrading/', pageCount: 1 },
    ]);
  });

  it('titles pages exactly as describeDocFile does on the whole page', () => {
    const tricky = [
      { sourcePath: 'a/README.md', markdown: 'Lead.\n\nSetext\n===\n\n> # Quoted `title`\n\n# Later\n' },
      { sourcePath: 'b/README.md', markdown: '## No title\n' },
      { sourcePath: 'c/02-empty.md', markdown: '#\n\n# Second\n' },
    ];
    const index = buildDocsIndex({ ...input, files: tricky });
    for (const file of tricky) {
      const indexed = index.pages.find((candidate) => candidate.sourcePath === file.sourcePath);
      expect(indexed?.title).toBe(describeDocFile(file.sourcePath, file.markdown).title);
    }
    expect(page(index, 'a').sections[0]).toMatchObject({ slug: '', depth: 0, heading: 'Quoted title' });
  });

  it('refuses files from the private folders', () => {
    for (const sourcePath of ['superpowers/plans/2026-12-03-x.md', 'plans/roadmap.md']) {
      expect(() => buildDocsIndex({ ...input, files: [...files, { sourcePath, markdown: '# Private\n' }] })).toThrow(/private docs file/);
    }
  });

  it('records code block titles and the page status', () => {
    const index = buildDocsIndex({
      files: [{ sourcePath: 'alpha/README.md', markdown: '# `alpha`\n\nStatus: Experimental\n\n```ts sample title="src/app.ts"\nexport {};\n```\n' }],
      commit: 'c',
      siteOrigin: 'https://docs.example.com',
      generatedAt: '2026-12-04T00:00:00.000Z',
    });
    const [page] = index.pages;
    expect(page?.status).toBe('experimental');
    expect(page?.codeBlocks).toEqual([{ lang: 'ts', code: 'export {};', title: 'src/app.ts', sectionSlug: 'alpha' }]);
    expect(page?.markdown).toContain('Status: Experimental');
  });

  it('gives each package the kind docs/README.md names', () => {
    const index = buildDocsIndex({
      files: [
        { sourcePath: 'README.md', markdown: '# Docs\n\n## Core\n\n| Package | What it covers | Kind |\n| --- | --- | --- |\n| [`alpha`](alpha/README.md) | A | Core |\n' },
        { sourcePath: 'alpha/README.md', markdown: '# `alpha`\n' },
      ],
      commit: 'c',
      siteOrigin: 'https://docs.example.com',
      generatedAt: '2026-12-04T00:00:00.000Z',
    });
    expect(index.packages.find((pkg) => pkg.package === 'alpha')?.kind).toBe('Core');
  });
});
