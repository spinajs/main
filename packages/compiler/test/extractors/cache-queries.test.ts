import 'mocha';
import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

const analyze = (name: string): Promise<ManifestFragment> => analyzePackage({ tsconfig: `test/fixtures/${name}/tsconfig.json`, packageRoot: `test/fixtures/${name}` });
const MERGED = 'throws InvalidOperation: that query is merged into the parent statement and never runs on its own. Call .cache() on the parent statement';
const PRINCIPAL = '.cache() on a statement filtered by .accessible() throws CacheOpaqueStatement, whatever its tags: a statement filtered per principal is not cached until authz names the tags of its filter';
const untracked = (model: string): string => `.cache() reads ${model}, which is not declared cacheable, and throws CacheUntrackedTable. Declare it with @Cacheable() or registerCacheable(${model})`;
const opaque = (what: string): string =>
  `.cache() without tags on a statement with ${what} throws CacheOpaqueStatement unless cache.orm.onOpaque is 'skip': the cache cannot tell which rows it reads. Name the tags its rows depend on: .cache({ ttl, tags: ['any:<table>'] })`;

describe('CACHE005 .cache() calls that throw', () => {
  it('reports each call the build can follow that throws at run time, at the name cache, the first refusal only', async () => {
    const fragment = await analyze('cache-pkg');
    expect(fragment.diagnostics.filter((d) => d.code === 'CACHE005').map((d) => [d.source?.file, d.source?.line, d.severity, d.message])).to.deep.equal([
      ['src/queries.ts', 7, 'warning', untracked('Order')],
      ['src/queries.ts', 8, 'warning', untracked('Order')],
      ['src/queries.ts', 9, 'warning', PRINCIPAL],
      ['src/queries.ts', 10, 'warning', opaque('a raw SQL fragment')],
      ['src/queries.ts', 12, 'warning', opaque('a sub-select')],
      ['src/queries.ts', 14, 'warning', PRINCIPAL],
      ['src/queries.ts', 16, 'warning', `.cache() in the populate callback of belongsTo relation "Customer" ${MERGED}`],
      ['src/queries.ts', 22, 'warning', `.cache() in the callback of leftJoin() ${MERGED}`],
      ['src/queries.ts', 24, 'warning', PRINCIPAL],
      ['src/queries.ts', 25, 'warning', untracked('Order')],
      ['src/queries.ts', 31, 'warning', `.cache() in the populate callback of belongsTo relation "Customer" ${MERGED}`],
    ]);
  });

  it('reports nothing in a package without @spinajs/cache-orm', async () => {
    const fragment = await analyze('pkg-n-plus-one');
    expect(fragment.diagnostics.filter((d) => d.code === 'CACHE005')).to.deep.equal([]);
  });
});
