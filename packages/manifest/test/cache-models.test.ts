import { expect } from 'chai';
import 'mocha';
import { mergeFragments, validateFragment } from '../src/index.js';
import type { CacheModelEntry } from '../src/index.js';
import { fragment, src } from './support.js';

const meta = { app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '2026-11-25T00:00:00.000Z' };
const row = (model: string, over: Partial<CacheModelEntry> = {}): CacheModelEntry => ({ model, source: src(model.slice(0, model.indexOf(':'))), ...over });

describe('cacheModels', () => {
  it('validates a fragment with cacheable models', () => {
    const rows = [row('billing:Invoice', { ttl: '10m', partitionBy: ['customer_id'], cache: 'hot' }), row('billing:Note', { ttl: 60000 })];
    expect(validateFragment(fragment('billing', { cacheModels: rows }))).to.deep.equal([]);
  });

  it('refuses a row whose ttl is neither a number nor a string', () => {
    const bad: unknown = { ...fragment('billing'), cacheModels: [{ model: 'billing:Invoice', ttl: true, source: src('billing') }] };
    expect(validateFragment(bad)).to.not.deep.equal([]);
  });

  it('merges dependencies first, then the app', () => {
    const merged = mergeFragments(fragment('app', { cacheModels: [row('billing:Payment')] }), [fragment('billing', { cacheModels: [row('billing:Invoice')] })], meta);
    expect(merged.cacheModels?.map((c) => c.model)).to.deep.equal(['billing:Invoice', 'billing:Payment']);
  });

  it('omits the section when no fragment declares a cacheable model', () => {
    expect(mergeFragments(fragment('app'), [fragment('billing')], meta)).to.not.have.property('cacheModels');
  });
});
