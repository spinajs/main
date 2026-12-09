import { PackBudgetError } from '@docs-platform/core/pack';
import { FIXTURE_PAGE_COUNT, fixtureIndex } from '@docs-platform/core/testing';
import { describe, expect, it } from 'vitest';

import { packageIndexFiles } from '../src/package-index.ts';

describe('packageIndexFiles', () => {
  it('packs the index into manifest, page chunks and search', async () => {
    const { files, pageCount } = packageIndexFiles(await fixtureIndex());
    expect(pageCount).toBe(FIXTURE_PAGE_COUNT);
    expect([...files.keys()]).toContain('manifest.json');
    expect([...files.keys()].some((name) => name.startsWith('pages-'))).toBe(true);
  });

  it('refuses an index that carries a private docs page', async () => {
    const index = await fixtureIndex();
    const [first] = index.pages;
    if (first === undefined) throw new Error('fixture index has no pages');
    const leaked = { ...index, pages: [...index.pages, { ...first, id: 'superpowers/plan', sourcePath: 'superpowers/plan.md' }] };
    expect(() => packageIndexFiles(leaked)).toThrow(/private docs file "superpowers\/plan\.md"/);
  });

  it('enforces the pack budget', async () => {
    const index = await fixtureIndex();
    expect(() => packageIndexFiles(index, { pagesBytes: 10, searchBytes: 10 })).toThrow(PackBudgetError);
  });
});
