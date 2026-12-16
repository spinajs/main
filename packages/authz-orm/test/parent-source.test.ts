import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';
import { Model, ModelBase, Primary } from '@spinajs/orm';

import { AccessResource, Parent, entryOf, registerParentSource, typesAbove } from '../src/index.js';
import type { ParentEntry } from '../src/index.js';
import { tableParents, unregisterResource } from '../src/registry.js';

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
    expect(entryOf(Lease)?.parents).to.deep.eq([{ ...TENANT, derived: true }]);
  });

  it('keep a declared parent of the same type once', () => {
    @AccessResource('declared_lease')
    class DeclaredLease extends ModelBase<DeclaredLease> {
      @Primary()
      public Id: number;

      @Parent('tenant')
      public tenant_id: string;
    }
    expect(entryOf(DeclaredLease)?.parents.filter((p) => p.type === 'tenant').map((p) => p.derived)).to.deep.eq([undefined]);
  });

  it('refuse a derived parent on a column declared as a parent of another type, naming the model', () => {
    @AccessResource('clash_lease')
    class ClashLease extends ModelBase<ClashLease> {
      @Primary()
      public Id: number;

      @Parent('org')
      public tenant_id: string;
    }
    try {
      expect(() => entryOf(ClashLease)).to.throw(AuthzConfigError, "ClashLease (resource 'clash_lease'): parent column tenant_id is @Parent('org') and derived as 'tenant'");
    } finally {
      // The registry outlives this file: every later walk over the registered classes would throw on this one.
      unregisterResource(ClashLease);
    }
  });

  it('refuse a derived parent of a class without @Parent on a column another class of the table declares as a parent of another type', () => {
    @Model('clash_rooms')
    @AccessResource('clash_room')
    class ClashRoom extends ModelBase<ClashRoom> {
      @Primary()
      public Id: number;

      @Parent('org')
      public tenant_id: string;
    }
    @Model('clash_rooms')
    @AccessResource('clash_room')
    class ClashRoomLease extends ModelBase<ClashRoomLease> {
      @Primary()
      public Id: number;

      public tenant_id: string;
    }
    try {
      expect(() => tableParents(ClashRoomLease, entryOf(ClashRoomLease)!)).to.throw(AuthzConfigError, "ClashRoomLease (resource 'clash_room'): parent column tenant_id is @Parent('org') on ClashRoom and derived as 'tenant' on ClashRoomLease");
    } finally {
      // Registered for this file only: the policy compile of a later file reads every registered class.
      unregisterResource(ClashRoom);
      unregisterResource(ClashRoomLease);
    }
  });

  it('follow only NOT NULL parents to the types a row lies under, derived ones only where a source derives them', () => {
    @AccessResource('ward_lease')
    class WardLease extends ModelBase<WardLease> {
      @Primary()
      public Id: number;

      public tenant_id: string;
    }
    @AccessResource('ward_clause')
    class WardClause extends ModelBase<WardClause> {
      @Primary()
      public Id: number;

      @Parent('ward_lease')
      public lease_id: number;
    }
    @AccessResource('ward_note')
    class WardNote extends ModelBase<WardNote> {
      @Primary()
      public Id: number;

      @Parent('ward_lease', { nullable: true })
      public lease_id: number;
    }
    // A tenant model as a process without @spinajs/tenancy-orm/authz builds it: no source derives its tenant column.
    @AccessResource('ward_contract')
    class WardContract extends ModelBase<WardContract> {
      @Primary()
      public Id: number;

      public tenant_id: string;
    }
    @AccessResource('ward_deed')
    class WardDeed extends ModelBase<WardDeed> {
      @Primary()
      public Id: number;

      @Parent('tenant')
      public tenant_id: string;
    }
    expect([WardLease, WardClause, WardNote, WardContract, WardDeed].map((c) => entryOf(c)?.type)).to.deep.eq(['ward_lease', 'ward_clause', 'ward_note', 'ward_contract', 'ward_deed']);
    expect(typesAbove('ward_lease', { required: true })).to.deep.eq(['tenant']);
    expect(typesAbove('ward_clause', { required: true })).to.deep.eq(['ward_lease', 'tenant']);
    expect(typesAbove('ward_note', { required: true })).to.deep.eq([]);
    expect(typesAbove('ward_note')).to.deep.eq(['ward_lease', 'tenant']);
    expect(typesAbove('ward_contract', { required: true })).to.deep.eq([]);
    expect(typesAbove('ward_deed', { required: true })).to.deep.eq(['tenant']);
  });
});
