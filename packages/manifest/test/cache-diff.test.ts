import { expect } from 'chai';
import 'mocha';
import { diffManifest, renderMarkdown } from '../src/index.js';
import type { CacheModelEntry, Change, Manifest, MiddlewareRef } from '../src/index.js';
import { controllerEntry, manifestWith, routeEntry, src } from './support.js';

const rows = (base: Manifest, head: Manifest): Change[] => diffManifest(base, head).changes.filter((c) => c.section === 'cache');
const cacheable = (model: string, over: Partial<CacheModelEntry> = {}): CacheModelEntry => ({ model, source: src(), ...over });
const cacheControl = (...options: unknown[]): MiddlewareRef => ({ type: 'CacheControl', options });
const responseCache = (options: Record<string, unknown>): MiddlewareRef => ({ type: 'ResponseCacheMiddleware', decoratorArgs: [options] });
const NO_STORE: MiddlewareRef = { type: 'NoStore', options: [] };
const withRoutes = (routes: ReadonlyArray<readonly [string, MiddlewareRef[]]>, middlewares: MiddlewareRef[] = []): Manifest =>
  manifestWith({ controllers: [controllerEntry({ className: 'Catalog', middlewares, routes: routes.map(([path, own]) => routeEntry('get', path, { middlewares: own })) })] });

describe('diffManifest cache', () => {
  it('reports nothing without cache declarations or for the same ones', () => {
    const same = withRoutes([['/catalog/a', [cacheControl(300, { public: true })]]]);
    expect(rows(manifestWith(), manifestWith())).to.deep.equal([]);
    expect(rows(same, same)).to.deep.equal([]);
    expect(rows(manifestWith({ cacheModels: [cacheable('app:Invoice')] }), manifestWith({ cacheModels: [cacheable('app:Invoice')] }))).to.deep.equal([]);
  });

  it('reports a model that becomes or stops being cacheable, and a changed ttl, partitionBy or cache', () => {
    const base = manifestWith({ cacheModels: [cacheable('app:Invoice', { ttl: '10m', partitionBy: ['customer_id'] }), cacheable('app:Note'), cacheable('app:Ledger', { cache: 'hot' })] });
    const head = manifestWith({ cacheModels: [cacheable('app:Invoice', { ttl: '5m', partitionBy: ['customer_id'] }), cacheable('app:Ledger', { cache: 'hot' }), cacheable('app:Payment', { partitionBy: ['org_id'] })] });
    expect(rows(base, head)).to.deep.equal([
      { section: 'cache', kind: 'changed', id: 'model app:Invoice', breaking: false, detail: 'ttl changed from 10m to 5m' },
      { section: 'cache', kind: 'removed', id: 'model app:Note', breaking: false, detail: 'no longer cacheable: its writes bump no tags, and .cache() on a statement that reads it throws CacheUntrackedTable' },
      { section: 'cache', kind: 'added', id: 'model app:Payment', breaking: false, detail: 'now cacheable (ttl none, partitionBy org_id, cache default)' },
    ]);
    const moved = rows(manifestWith({ cacheModels: [cacheable('app:Ledger', { partitionBy: ['org_id'] })] }), manifestWith({ cacheModels: [cacheable('app:Ledger', { partitionBy: ['org_id', 'region'], cache: 'hot' })] }));
    expect(moved.map((c) => c.detail)).to.deep.equal(['partitionBy changed from org_id to org_id, region; cache changed from default to hot']);
  });

  it("reports a route whose own or its controller's cache declarations changed", () => {
    const base = withRoutes([
      ['/catalog/a', [cacheControl(300, { public: true })]],
      ['/catalog/b', []],
      ['/catalog/c', [NO_STORE]],
      ['/catalog/d', [responseCache({ ttl: '1m' })]],
    ]);
    const head = withRoutes([
      ['/catalog/a', [cacheControl(300, { public: true, vary: ['Cookie'] })]],
      ['/catalog/b', [responseCache({ ttl: '1m', scope: 'shared' })]],
      ['/catalog/c', []],
      ['/catalog/d', [responseCache({ ttl: '1m' })]],
      ['/catalog/e', [cacheControl(60)]],
      ['/catalog/f', []],
    ]);
    expect(rows(base, head)).to.deep.equal([
      { section: 'cache', kind: 'changed', id: 'GET /catalog/a', breaking: false, detail: 'cache declaration changed from CacheControl(300,{"public":true}) to CacheControl(300,{"public":true,"vary":["Cookie"]})' },
      { section: 'cache', kind: 'added', id: 'GET /catalog/b', breaking: false, detail: 'now declares ResponseCache({"scope":"shared","ttl":"1m"})' },
      { section: 'cache', kind: 'removed', id: 'GET /catalog/c', breaking: false, detail: 'no longer declares NoStore()' },
      { section: 'cache', kind: 'added', id: 'GET /catalog/e', breaking: false, detail: 'declares CacheControl(60)' },
    ]);
    const controllerWide = rows(withRoutes([['/catalog/x', []]]), withRoutes([['/catalog/x', []]], [cacheControl(60), { type: 'CacheControl' }]));
    expect(controllerWide).to.deep.equal([{ section: 'cache', kind: 'added', id: 'GET /catalog/x', breaking: false, detail: 'now declares CacheControl(60), CacheControl(?)' }]);
  });

  it('renders the rows as the last section and never as breaking', () => {
    const diff = diffManifest(withRoutes([['/catalog/a', []]]), withRoutes([['/catalog/a', [NO_STORE]]]));
    expect(diff.breaking).to.equal(false);
    expect(renderMarkdown(diff)).to.contain('### cache\n\n| Change | Id | Breaking | Detail |\n| --- | --- | --- | --- |\n| added | `GET /catalog/a` | no | now declares NoStore() |');
  });
});
