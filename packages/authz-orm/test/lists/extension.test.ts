import * as chai from 'chai';
import 'mocha';
import { DeleteQueryExtension, SelectQueryExtension, UpdateQueryExtension } from '@spinajs/orm';

import { AuthzAccessFieldsExtension, AuthzDeleteExtension, AuthzSelectExtension, AuthzUpdateExtension } from '../../src/index.js';

const expect = chai.expect;

describe('authz-orm query extensions', () => {
  it('add accessible, unscoped and within to select, update and delete builders', () => {
    const select = new AuthzSelectExtension();
    const update = new AuthzUpdateExtension();
    const remove = new AuthzDeleteExtension();
    expect(select).to.be.instanceOf(SelectQueryExtension);
    expect(update).to.be.instanceOf(UpdateQueryExtension);
    expect(remove).to.be.instanceOf(DeleteQueryExtension);
    expect(Object.keys(select.methods)).to.deep.equal(['accessible', 'unscoped', 'within']);
    expect(update.methods).to.equal(select.methods);
    expect(remove.methods).to.equal(select.methods);
  });

  it('share one name, which collides on none of the three builders', () => {
    expect([new AuthzSelectExtension().name, new AuthzUpdateExtension().name, new AuthzDeleteExtension().name]).to.deep.equal(['authz-orm', 'authz-orm', 'authz-orm']);
  });

  it('add withAccess and withFields to select builders only', () => {
    const extension = new AuthzAccessFieldsExtension();
    expect(extension).to.be.instanceOf(SelectQueryExtension);
    expect(Object.keys(extension.methods)).to.deep.equal(['withAccess', 'withFields']);
  });
});
