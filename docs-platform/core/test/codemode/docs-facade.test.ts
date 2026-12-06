import { describe, expect, it } from 'vitest';

import { DocsFacade } from '../../src/codemode/docs-facade.ts';
import { createFixtureStore } from './fixture-store.ts';

describe('DocsFacade', () => {
  it('search returns whole pages with absolute URLs and scores', () => {
    const [first] = new DocsFacade(createFixtureStore()).search('savepoint', { package: 'orm' });
    expect(first?.id).toBe('orm/05-transactions');
    expect(first?.url).toBe('https://docs.example.com/orm/05-transactions/');
    expect(first?.rawUrl).toBe('https://docs.example.com/orm/05-transactions.md');
    expect(first?.score).toBeGreaterThan(0);
    expect(first?.markdown).toContain('## Savepoints');
  });

  it('search returns a page once when several of its sections match', () => {
    expect(new DocsFacade(createFixtureStore()).search('savepoint').map((p) => p.id)).toEqual(['orm/05-transactions']);
  });

  it('search clamps the limit to the facade maximum and applies the default', () => {
    const store = createFixtureStore();
    const facade = new DocsFacade(store);
    facade.search('orm', { limit: 1000 });
    facade.search('orm');
    expect(store.searchCalls.map((c) => c.opts?.limit)).toEqual([25, 10]);
  });

  it('search rejects a non-string query with a message naming the call', () => {
    expect(() => new DocsFacade(createFixtureStore()).search(42)).toThrow('docs.search: query must be a string');
  });

  it('sections carry the store slugs, the store section text and the store URLs', () => {
    const page = new DocsFacade(createFixtureStore()).page('orm/05-transactions');
    expect(page?.sections.map((s) => s.slug)).toEqual(['transactions', 'savepoints', 'isolation-levels']);
    expect(page?.sections[0]?.url).toBe('https://docs.example.com/orm/05-transactions/');
    expect(page?.sections[1]).toEqual({
      slug: 'savepoints',
      heading: 'Savepoints',
      depth: 2,
      parentSlug: 'transactions',
      markdown: '## Savepoints\n\nUse a savepoint.\n',
      url: 'https://docs.example.com/orm/05-transactions/#savepoints',
    });
  });

  it('code blocks and links carry absolute URLs with anchors from the store', () => {
    const page = new DocsFacade(createFixtureStore()).page('orm/05-transactions');
    expect(page?.codeBlocks[0]).toEqual({
      lang: 'ts',
      code: "await db.transaction(async (tx) => { await tx.savepoint('a'); });",
      section: 'savepoints',
      url: 'https://docs.example.com/orm/05-transactions/#savepoints',
    });
    expect(page?.codeBlocks[1]?.url).toBe('https://docs.example.com/orm/05-transactions/');
    expect(page?.links).toEqual([{ targetId: 'di', anchor: 'scopes', url: 'https://docs.example.com/di/#scopes' }]);
  });

  it('page returns undefined for an unknown id', () => {
    expect(new DocsFacade(createFixtureStore()).page('nope')).toBeUndefined();
  });

  it('load keeps the given order, skips unknown ids and enforces the batch limit', () => {
    const facade = new DocsFacade(createFixtureStore());
    expect(facade.load(['di', 'nope', 'orm']).map((p) => p.id)).toEqual(['di', 'orm']);
    expect(() => facade.load(Array.from({ length: 51 }, (_, i) => `p${String(i)}`))).toThrow('docs.load: at most 50 ids per call, got 51');
    expect(() => facade.load('di')).toThrow('docs.load: ids must be an array of strings');
  });

  it('pages returns summaries without content, optionally for one package', () => {
    const facade = new DocsFacade(createFixtureStore());
    const orm = facade.pages({ package: 'orm' });
    expect(orm.map((p) => p.id)).toEqual(['orm/05-transactions', 'orm']);
    expect(orm[0]).toEqual({
      id: 'orm/05-transactions',
      title: 'Transactions',
      package: 'orm',
      url: 'https://docs.example.com/orm/05-transactions/',
      rawUrl: 'https://docs.example.com/orm/05-transactions.md',
    });
    expect(facade.pages()).toHaveLength(3);
  });

  it('packages returns absolute URLs', () => {
    expect(new DocsFacade(createFixtureStore()).packages()[0]).toEqual({
      package: 'di',
      title: 'di',
      url: 'https://docs.example.com/di/',
      pageCount: 1,
    });
  });

  it('call dispatches the five API methods and rejects any other name', () => {
    const facade = new DocsFacade(createFixtureStore());
    expect(facade.call('packages', [])).toEqual(facade.packages());
    expect(facade.call('page', ['di'])).toEqual(facade.page('di'));
    expect(() => facade.call('getSection', ['di', 'scopes'])).toThrow('docs.getSection does not exist');
  });
});
