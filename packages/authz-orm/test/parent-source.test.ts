import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';
import { ModelBase, Primary } from '@spinajs/orm';

import { AccessResource, Parent, entryOf, registerParentSource } from '../src/index.js';
import type { ParentEntry } from '../src/index.js';

const expect = chai.expect;

const TENANT: ParentEntry = { property: 'tenant_id', column: 'tenant_id', type: 'tenant', nullable: false };
// By name, so the classes of this file get the parent whatever runs first; no other test class ends in Lease.
registerParentSource((model) => (typeof model === 'function' && model.name.endsWith('Lease') ? [TENANT] : []));

describe('authz-orm parent sources', () => {
  it('add the parents they derive to an entry when it is read, with no boot', () => {
    @AccessResource('lease')
    class Lease extends ModelBase<Lease> {
      @Primary()
      public Id: number;

      public tenant_id: string;
    }
    expect(entryOf(Lease)?.parents).to.deep.eq([TENANT]);
  });

  it('keep a declared parent of the same type once', () => {
    @AccessResource('declared_lease')
    class DeclaredLease extends ModelBase<DeclaredLease> {
      @Primary()
      public Id: number;

      @Parent('tenant')
      public tenant_id: string;
    }
    expect(entryOf(DeclaredLease)?.parents.filter((p) => p.type === 'tenant')).to.have.length(1);
  });

  it('refuse a derived parent on a column declared as a parent of another type, naming the model', () => {
    @AccessResource('clash_lease')
    class ClashLease extends ModelBase<ClashLease> {
      @Primary()
      public Id: number;

      @Parent('org')
      public tenant_id: string;
    }
    expect(() => entryOf(ClashLease)).to.throw(AuthzConfigError, "ClashLease (resource 'clash_lease'): parent column tenant_id is @Parent('org') and derived as 'tenant'");
  });
});
