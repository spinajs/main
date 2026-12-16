import 'mocha';
import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';

describe('the origin of a Model decorator', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/model-origin-pkg/tsconfig.json', packageRoot: 'test/fixtures/model-origin-pkg' });
  });

  it('makes no model of a Model decorator another package declares, and keeps the real table name', () => {
    expect(fragment.models.find((m) => m.className === 'Product')?.tableName).to.equal('products');
    expect(fragment.models.some((m) => m.className === 'Archived')).to.equal(false);
  });

  it('still makes a model of a Model decorator whose origin the build cannot resolve', () => {
    expect(fragment.models.find((m) => m.className === 'Thing')?.tableName).to.equal('things');
  });
});
