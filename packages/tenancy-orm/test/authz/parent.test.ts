import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AuthzConfigError, AuthzContributor, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { AccessResource, AncestorRecord, entryOf, rebuildNodes } from '@spinajs/authz-orm';
import { Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { DI } from '@spinajs/di';
import { tenantRecord } from '@spinajs/tenancy';

import { Tenant } from '../../src/index.js';
import { AuthzTenantAccess, TENANT_ADMIN_ROLE, TENANT_MEMBER_ROLE, TENANT_TYPE, TenantResourceCheck, checkTenantResources, tenantParentOf, tenantResource } from '../../src/authz/index.js';
import { everywhere, inTenant } from '../support/scope.js';
import { Contract } from './support/models.js';
import { authzStack, grant, person } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TENANT_PARENT = { property: 'tenant_id', column: 'tenant_id', type: TENANT_TYPE, nullable: false, derived: true };

// Decorated at load, before the stack boots in this process: tenant models are declared before the application boots.
@Connection('default')
@Model('lease')
@AccessResource('lease')
@Tenant()
class Lease extends ModelBase<Lease> {
  @Primary()
  public Id: number;

  public tenant_id: string;
}

@Connection('default')
@Model('lease_b')
@Tenant()
@AccessResource('lease_b')
class LeaseB extends ModelBase<LeaseB> {
  @Primary()
  public Id: number;

  public tenant_id: string;
}

// The deletion's authz part (lifecycle.test.ts) reads the rows of every tenant @AccessResource model of the process.
@Migration('default')
export class TenancyAuthzParentTest_2026_12_02_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    for (const name of ['lease', 'lease_b']) {
      await connection.schema().createTable(name, (table) => {
        table.int('Id').primaryKey();
        table.string('tenant_id', 64).notNull();
      });
    }
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('lease');
    await connection.schema().dropTable('lease_b');
  }
}

describe('the tenant parent of a tenant model that is an @AccessResource', function () {
  this.timeout(60000);

  before(async () => {
    await authzStack();
  });

  it('is the tenant column, in either decorator order', () => {
    expect(entryOf(Lease)?.parents).to.deep.include(TENANT_PARENT);
    expect(entryOf(LeaseB)?.parents).to.deep.include(TENANT_PARENT);
    expect(entryOf(Contract)?.parents).to.deep.include(TENANT_PARENT);
  });

  it('lets a role held at the tenant reach the rows of that tenant only', async () => {
    const member = person('member');
    await grant(member, TENANT_MEMBER_ROLE, tenantResource('acme'));
    await everywhere(() => Contract.insert([{ Id: 11, tenant_id: 'acme', title: 'a' }, { Id: 12, tenant_id: 'globex', title: 'g' }]));
    const { authz } = await authzStack();

    // Across all tenants: the adapter loads the row through Contract.query(), which needs a tenant scope (TenantRequired otherwise).
    expect(await everywhere(() => authz.can(member, 'contract:read', { type: 'contract', id: '11' }))).to.eq(true);
    expect(await everywhere(() => authz.can(member, 'contract:read', { type: 'contract', id: '12' }))).to.eq(false);
  });

  it('is recorded for a row written inside its tenant', async () => {
    const admin = person('admin');
    await grant(admin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    await inTenant('acme', () => Contract.insert({ Id: 13, title: 'written in acme' }));
    const { authz } = await authzStack();

    expect(await everywhere(() => authz.can(admin, 'contract:read', { type: 'contract', id: '13' }))).to.eq(true);
    expect(await new AuthzTenantAccess().canEnter(admin, tenantRecord({ id: 'acme' }))).to.eq(true);
  });

  it('is what a rebuild of the rows computes, as authz:ancestors-rebuild does', async () => {
    const { orm, authz } = await authzStack();
    const driver = orm.Connections.get('sqlite');
    if (driver === undefined) throw new Error('the test stack has no sqlite connection');
    const ref = { type: 'contract', id: '21' };
    await everywhere(() => Contract.insert({ Id: 21, tenant_id: 'acme', title: 'rebuilt' }));
    await runWithPrincipal(SYSTEM, async () => {
      await AncestorRecord.destroy().where({ resource_type: 'contract', resource_id: '21' });
      await everywhere(() => rebuildNodes(driver, [ref]));
    });

    // Across all tenants, as the can() calls above: ancestors() loads the row through Contract.query() (TenantRequired outside a scope).
    const chain = await everywhere(async () => (await authz.ancestors?.(ref)) ?? []);
    expect(chain.map((r) => `${r.type}:${r.id ?? ''}`)).to.include('tenant:acme');
  });

  it('refuses a schema-mode @AccessResource model at the authz boot and wherever its entry is read, naming it', () => {
    @AccessResource('placed')
    class Placed extends ModelBase<Placed> {
      @Primary()
      public Id: number;
    }
    // A stand-in: a TenantModelEntry cannot hold isolation 'schema' yet.
    const schemaMode = (model: unknown) => (model === Placed ? { isolation: 'schema', column: '' } : undefined);

    expect(() => checkTenantResources(schemaMode)).to.throw(AuthzConfigError, 'Placed is a schema-mode tenant model');
    expect(() => tenantParentOf(Placed, schemaMode)).to.throw(AuthzConfigError, 'Placed is a schema-mode tenant model');
    expect(() => checkTenantResources()).to.not.throw();
    expect(DI.getRegisteredTypes(AuthzContributor)).to.include(TenantResourceCheck);
  });

  it('leaves a row-mode @AccessResource model without a primary key to the other boot checks, as every such model', () => {
    @AccessResource('keyless')
    class Keyless extends ModelBase<Keyless> {
      public tenant_id: string;
    }
    const rowMode = (model: unknown) => (model === Keyless ? { isolation: 'row', column: 'tenant_id' } : undefined);

    try {
      expect(() => checkTenantResources(rowMode)).to.not.throw();
    } finally {
      // The registry outlives this file: a keyless resource model would fail every later ancestor write of the run.
      (Primary() as PropertyDecorator)(Keyless.prototype, 'Id');
    }
  });
});
