import { buildDocsIndex, type IndexPage } from '@docs-platform/model/build-index';
import MiniSearch from 'minisearch';
import { describe, expect, it } from 'vitest';

import { SEARCH_INDEX_OPTIONS, type PackedPage, type PackedSection } from '../src/pack/format.ts';
import { PackBudgetError, isDocsIndex, packIndex, packPage, sectionBody } from '../src/pack/pack-index.ts';

const index = buildDocsIndex({
  files: [
    {
      sourcePath: 'di/01-registering-services.md',
      markdown: '# Registering services\n\nIntro.\n\n## How it works\n\nBody.\n\n### Keys are names\n\nKeys.\n\n## Example\n\nEx.\n',
    },
    { sourcePath: 'di/README.md', markdown: '# DI\n\nContainer.\n' },
  ],
  commit: 'c0ffee',
  siteOrigin: 'https://docs.example.com',
  generatedAt: '2026-01-01T00:00:00.000Z',
});

function indexPage(id: string): IndexPage {
  const found = index.pages.find((page) => page.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

function section(page: PackedPage, slug: string): PackedSection {
  const found = page.sections.find((candidate) => candidate.slug === slug);
  if (!found) throw new Error(`missing ${slug}`);
  return found;
}

function parseArray(text: string | undefined): unknown[] {
  const value: unknown = JSON.parse(text ?? 'null');
  if (!Array.isArray(value)) throw new Error('not an array');
  return value;
}

describe('packPage', () => {
  it('turns section markdown into offsets; end covers subsections', () => {
    const page = packPage(indexPage('di/01-registering-services'));
    const howItWorks = section(page, 'how-it-works');
    expect(page.markdown.slice(howItWorks.start, howItWorks.end)).toBe('## How it works\n\nBody.\n\n### Keys are names\n\nKeys.\n\n');
    expect(page.markdown.slice(howItWorks.start, howItWorks.ownEnd)).toBe('## How it works\n\nBody.\n\n');
    expect(sectionBody(page.markdown, howItWorks)).toBe('\nBody.\n\n');
    expect(section(page, 'registering-services').end).toBe(page.markdown.length);
  });

  it('keeps the page status', () => {
    expect(packPage({ ...indexPage('di'), status: 'experimental' }).status).toBe('experimental');
    expect(packPage(indexPage('di'))).not.toHaveProperty('status');
  });

  it('keeps no section markdown copy', () => {
    expect(JSON.stringify(packPage(indexPage('di')).sections)).not.toContain('markdown');
  });

  it('rejects a page whose sections do not partition its markdown', () => {
    const broken = { ...indexPage('di'), markdown: `${indexPage('di').markdown}extra` };
    expect(() => packPage(broken)).toThrow(/partition/);
  });
});

describe('packIndex', () => {
  it('writes a manifest, one page chunk and a search index', () => {
    const { manifest, files } = packIndex(index);
    expect(manifest).toMatchObject({
      formatVersion: 1,
      commit: 'c0ffee',
      siteOrigin: 'https://docs.example.com',
      pageCount: 2,
      sectionCount: 5,
      pageChunks: ['pages-000.json'],
      searchIndex: 'search.json',
    });
    expect([...files.keys()].sort()).toEqual(['manifest.json', 'pages-000.json', 'search.json']);
  });

  it('splits pages into chunks near the target size, keeping order', () => {
    const { manifest, files } = packIndex(index, { chunkTargetBytes: 10 });
    expect(manifest.pageChunks).toEqual(['pages-000.json', 'pages-001.json']);
    expect(manifest.pageChunks.flatMap((name) => parseArray(files.get(name)))).toHaveLength(2);
  });

  it('indexes one search document per section', () => {
    const { files } = packIndex(index);
    const search = MiniSearch.loadJSON(files.get('search.json') ?? '', SEARCH_INDEX_OPTIONS);
    expect(search.documentCount).toBe(5);
    expect(search.search('keys').map((result): unknown => result.id)).toContain(3);
  });

  it('fails when the index exceeds the budget', () => {
    expect(() => packIndex(index, { budget: { pagesBytes: 10, searchBytes: 1e9 } })).toThrow(PackBudgetError);
  });
});

describe('isDocsIndex', () => {
  it('accepts a version 1 index and rejects anything else', () => {
    expect(isDocsIndex(index)).toBe(true);
    expect(isDocsIndex({ ...index, version: 2 })).toBe(false);
    expect(isDocsIndex({ version: 1 })).toBe(false);
    expect(isDocsIndex(null)).toBe(false);
  });
});
