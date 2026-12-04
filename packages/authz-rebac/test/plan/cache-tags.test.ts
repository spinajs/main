import * as chai from 'chai';
import 'mocha';

import { PermissionRegistryImpl } from '@spinajs/authz';
import type { PermissionDef } from '@spinajs/authz';

import { RebacTuplesTerm } from '../../src/plan/tuples-term.js';
import { caveatModel } from '../support/caveat-world.js';
import { setup } from '../support/world.js';

const expect = chai.expect;

function docRead(): PermissionDef {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read', types: ['doc'], list: true }], 'test');
  registry.freeze();
  return registry.require('doc:read');
}

describe('ReBAC plans a cache may keep', () => {
  it('a permission that reaches no caveat may be kept; one that reaches a caveat, or another type, may not', async () => {
    const { model } = await setup();

    expect(model.listPlanCacheable(docRead(), 'doc')).to.eq(true);
    expect(model.listPlanCacheable(docRead(), 'folder')).to.eq(false);
    expect((await caveatModel()).listPlanCacheable(docRead(), 'doc')).to.eq(false);
  });

  it('a tuples term names no tag of its own, and none for args a caveat decided', () => {
    const term = new RebacTuplesTerm();

    expect(term.cacheTags({ tuples: { relation: 'viewer', subjects: ['user:alice'] } })).to.deep.equal([]);
    expect(term.cacheTags({ any: [{ tuples: { relation: 'viewer', subjects: [], conditional: [{ caveat: 'a'.repeat(64), subjects: ['user:alice'] }] } }] })).to.equal(undefined);
  });
});
