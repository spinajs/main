import 'mocha';
import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

const analyze = (name: string): Promise<ManifestFragment> => analyzePackage({ tsconfig: `test/fixtures/${name}/tsconfig.json`, packageRoot: `test/fixtures/${name}` });

describe('cacheable models', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyze('cache-pkg');
  });

  it('records @Cacheable, a cacheable base class, a dependency fragment and literal registerCacheable calls, sorted by source', () => {
    expect(fragment.cacheModels?.map((r) => [r.model, r.ttl, r.partitionBy, r.cache])).to.deep.equal([
      ['cache-pkg:Customer', undefined, undefined, undefined],
      ['cache-pkg:Note', undefined, undefined, 'catalog'],
      ['cache-pkg:Invoice', '10m', ['customer_id'], undefined],
      ['cache-pkg:LocalProduct', '1h', undefined, undefined],
      ['cache-pkg:Audit', 60000, undefined, undefined],
      ['@spinajs/queue:JobModel', undefined, undefined, undefined],
    ]);
  });

  it('points a row at the registration that made the model cacheable', () => {
    const at = (model: string): unknown[] => {
      const found = fragment.cacheModels?.find((r) => r.model === model);
      return [found?.source.file, found?.source.line];
    };
    expect([at('cache-pkg:Audit'), at('cache-pkg:Note'), at('cache-pkg:LocalProduct')]).to.deep.equal([
      ['src/models.ts', 44],
      ['src/models.ts', 12],
      ['src/models.ts', 41],
    ]);
  });

  it('leaves out a model nothing declares, and the section of a package without cacheable models', async () => {
    expect(fragment.cacheModels?.some((r) => r.model === 'cache-pkg:Order')).to.equal(false);
    expect(await analyze('tenancy-pkg')).to.not.have.property('cacheModels');
  });
});
