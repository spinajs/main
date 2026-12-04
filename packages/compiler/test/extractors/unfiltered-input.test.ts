import { expect } from 'chai';
import type { ManifestFragment, PolicyRef } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';

describe('@UnfilteredInput on a route', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/authz-pkg/tsconfig.json', packageRoot: 'test/fixtures/authz-pkg' });
  });
  const accessOf = (id: string): PolicyRef[][] | undefined => fragment.authz?.entryPoints.find((e) => e.id === id)?.access;

  it("is on the access ref of the entry point: the class's reason, or the route's own", () => {
    const fromClass = { unfilteredInput: 'an admin sets the password of a new user' };
    const own = { unfilteredInput: 'the import file carries every column' };
    expect(accessOf('POST /admin/users')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:create', fromClass] }]]);
    expect(accessOf('POST /admin/import')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:create', own] }, { type: 'AccessPolicy', options: ['user:import', own] }]]);
  });

  it("takes a base class's reason, read through a constant and an import alias; an application decorator of that name adds none", () => {
    const inherited = { unfilteredInput: 'a migration replays every column' };
    expect(accessOf('POST /sync/users')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:sync', inherited] }]]);
    expect(accessOf('POST /sync/lookalike')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:look', inherited] }]]);
  });

  it("keeps the base route's reason on a subclass that overrides the handler without a decorator", () => {
    expect(accessOf('POST /reimport/rows')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:rows', { unfilteredInput: 'the rows carry every column' }] }]]);
  });

  it("prefers the base route's reason to a class-level one of the subclass, as the runtime's descriptor copy does", () => {
    expect(accessOf('POST /reclass/rows')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:rows', { unfilteredInput: 'the rows carry every column' }] }]]);
  });

  it('records the source text of a reason the build cannot read, as the route is still unfiltered', () => {
    expect(accessOf('POST /sync/computed')).to.deep.equal([[{ type: 'AccessPolicy', options: ['user:computed', { unfilteredInput: 'reasonOf()' }] }]]);
  });
});
