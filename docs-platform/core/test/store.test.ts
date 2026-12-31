import { beforeAll, describe, expect, it } from 'vitest';

import { packIndex } from '../src/pack/pack-index.ts';
import { inMemoryPackedSource } from '../src/pack/packed-source.ts';
import { loadPackedDocs } from '../src/store/load.ts';
import type { LoadedDocs } from '../src/store/memory-store.ts';
import type { DocsStore } from '../src/store/types.ts';
import { FIXTURE_COMMIT, FIXTURE_PAGE_COUNT, FIXTURE_SITE_ORIGIN, fixtureDocs, fixtureIndex } from './support/fixture-index.ts';

let docs: LoadedDocs;
let store: DocsStore;

beforeAll(async () => {
  docs = await fixtureDocs();
  store = docs.store;
});

describe('loading', () => {
  it('reports the index header', () => {
    expect(docs.info).toMatchObject({ commit: FIXTURE_COMMIT, siteOrigin: FIXTURE_SITE_ORIGIN, pageCount: FIXTURE_PAGE_COUNT });
    expect(store.siteOrigin).toBe(FIXTURE_SITE_ORIGIN);
  });

  it('applies host overrides for the origin and the commit', async () => {
    const { files } = packIndex(await fixtureIndex());
    const local = await loadPackedDocs(inMemoryPackedSource(files), { siteOrigin: 'http://localhost:4321', commit: 'abc' });
    expect(local.info).toMatchObject({ siteOrigin: 'http://localhost:4321', commit: 'abc' });
    expect(local.store.getPage('di')?.siteUrl).toBe('http://localhost:4321/di/');
  });

  it('refuses assets that do not match their manifest', async () => {
    const { files } = packIndex(await fixtureIndex());
    const broken = new Map(files);
    broken.set('manifest.json', (files.get('manifest.json') ?? '').replace(/"sectionCount":\d+/, '"sectionCount":1'));
    await expect(loadPackedDocs(inMemoryPackedSource(broken))).rejects.toThrow(/inconsistent/);
  });
});

describe('search', () => {
  const ids = (query: string, opts?: { package?: string; limit?: number }): string[] =>
    store.search(query, opts).map((hit) => hit.pageId);

  it('ranks the registering page in the top 3 for "register service"', () => {
    expect(ids('register service').slice(0, 3)).toContain('di/01-registering-services');
  });

  it('returns section hits with anchors and site urls', () => {
    const [hit] = store.search('replacing registered');
    expect(hit).toMatchObject({
      pageId: 'di/01-registering-services',
      sectionSlug: 'replacing-a-registered-service',
      url: '/di/01-registering-services/#replacing-a-registered-service',
      siteUrl: 'https://docs.example.com/di/01-registering-services/#replacing-a-registered-service',
    });
    expect(hit?.snippet).toContain('last registration wins');
  });

  it('filters by package', () => {
    const hits = store.search('transaction', { package: 'orm' });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.package === 'orm')).toBe(true);
    expect(hits[0]?.pageId).toBe('orm/08-transactions');
  });

  it('tolerates a typo', () => {
    expect(ids('lifetme')[0]).toBe('di/04-lifetimes');
  });

  it('returns at most two hits per page and honours the limit', () => {
    const hits = store.search('register', { limit: 25 });
    expect(hits.filter((hit) => hit.pageId === 'di/01-registering-services').length).toBeLessThanOrEqual(2);
    expect(store.search('register', { limit: 1 })).toHaveLength(1);
  });

  it('returns nothing for a blank query', () => {
    expect(store.search('   ')).toEqual([]);
  });
});

describe('pages and sections', () => {
  it('finds a page by id, path, url or file name', () => {
    for (const id of [
      'di/01-registering-services',
      '/di/01-registering-services/',
      'https://docs.example.com/di/01-registering-services/',
      'docs/di/01-registering-services.md',
    ]) {
      expect(store.getPage(id)?.id).toBe('di/01-registering-services');
    }
    expect(store.getPage('di/README')?.id).toBe('di');
    expect(store.getPage('')?.siteUrl).toBe('https://docs.example.com/docs/');
    expect(store.getPage('nope')).toBeUndefined();
  });

  it('exposes an outline with section urls', () => {
    const page = store.getPage('di/01-registering-services');
    expect(page?.siteUrl).toBe('https://docs.example.com/di/01-registering-services/');
    expect(page?.sections.map((section) => section.slug)).toEqual([
      'registering-services',
      'how-it-works',
      'keys-are-names',
      'replacing-a-registered-service',
      'example',
      'example-1',
    ]);
    expect(page?.sections[0]?.url).toBe('/di/01-registering-services/');
  });

  it('returns a section with its subsections by slug, anchor or heading', () => {
    for (const key of ['how-it-works', '#how-it-works', 'How it works']) {
      const section = store.getSection('di/01-registering-services', key);
      expect(section?.markdown).toContain('### Keys are names');
      expect(section?.markdown).not.toContain('## Replacing');
      expect(section?.subsections.map((sub) => sub.slug)).toEqual(['keys-are-names']);
    }
    expect(store.getSection('di/01-registering-services', 'example-1')?.markdown).toContain('second transport');
    expect(store.getSection('di/01-registering-services', 'missing')).toBeUndefined();
  });

  it('lists packages and pages', () => {
    expect(store.listPackages().map((pkg) => pkg.package)).toEqual(['configuration', 'di', 'general', 'http', 'orm', 'upgrading']);
    expect(store.listPackages().find((pkg) => pkg.package === 'di')).toMatchObject({ pageCount: 3, siteUrl: 'https://docs.example.com/di/' });
    expect([...store.pages()]).toHaveLength(FIXTURE_PAGE_COUNT);
  });
});
