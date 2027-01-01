import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';

describe('options of @Access and @SocketAccess held in a constant', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/authz-pkg/tsconfig.json', packageRoot: 'test/fixtures/authz-pkg' });
  });

  const access = (id: string) => fragment.authz?.entryPoints.find((e) => e.id === id)?.access;
  const owner = { type: 'OwnerPolicy', options: [] };
  const docRule = [[{ type: 'AccessPolicy', options: ['doc:read', { resource: { type: 'doc' } }] }, owner]];

  it('record the resource and the also policies of a route', () => {
    expect(access('GET /constant/options/:id')).to.deep.equal(docRule);
  });

  it('record them through a spread', () => {
    expect(access('GET /constant/spread/:id')).to.deep.equal(docRule);
  });

  it('record them on the class', () => {
    expect(access('GET /constantclass/plain')).to.deep.equal(docRule);
  });

  it('record an also list held in a constant', () => {
    expect(access('GET /constant/also')).to.deep.equal([[{ type: 'AccessPolicy', options: ['doc:read'] }, owner]]);
  });

  it('record the also policies of a socket command', () => {
    expect(access('constantsocket.ping')).to.deep.equal([[{ type: 'SocketAccessPolicy', options: ['doc:read'] }, owner]]);
  });
});
