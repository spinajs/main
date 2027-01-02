import 'mocha';
import { expect } from 'chai';

import { AuthzAdminFailure, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { AccessResource, AncestorRecord, Parent, classesOf, rebuildNodes, typesAbove } from '@spinajs/authz-orm';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { registerTenantModel } from '../../src/index.js';
import { TENANT_MEMBER_ROLE, TENANT_TYPE, tenantResource } from '../../src/authz/index.js';
import { everywhere } from '../support/scope.js';
import { Contract } from './support/models.js';
import { authzStack, run } from './support/stack.js';

type SetRef = { readonly role: string; readonly scope: ResourceRef };
type Outcome = 'granted' | { readonly code: string; readonly field?: string; readonly message: string };

const contract = (id: number): ResourceRef => ({ type: 'contract', id: String(id) });
// test.support is a subject-set role without scope types: a set of it may sit at a contract row.
const partiesOf = (id: number): SetRef => ({ role: 'test.support', scope: contract(id) });
const ACME_MEMBERS: SetRef = { role: TENANT_MEMBER_ROLE, scope: tenantResource('acme') };
const grantSet = (set: SetRef, role: string, scope: ResourceRef): Promise<Outcome> =>
  everywhere(() => run([{ kind: 'assignment.grant', subject: { set }, role, scope }], SYSTEM)).then(
    (): Outcome => 'granted',
    (e: unknown): Outcome => {
      if (e instanceof AuthzAdminFailure) return { code: e.code, field: e.field, message: e.message };
      throw e;
    },
  );
const dropLinks = (ids: readonly number[]): Promise<void> =>
  runWithPrincipal(SYSTEM, async () => {
    for (const id of ids) await AncestorRecord.destroy().where({ resource_type: 'contract', resource_id: String(id) });
  });

@Connection('default')
@Model('annex')
@AccessResource('annex')
class Annex extends ModelBase<Annex> {
  @Primary()
  public Id: number;

  public tenant_id: string;
}

// The authz boot records the coverage of every declared resource, which reads its table name.
@Migration('default')
export class TenancyAuthzSetLinksTest_2027_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('annex', (table) => {
      table.int('Id').primaryKey();
      table.string('tenant_id', 64).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('annex');
  }
}

const annex: { ormResolved?: boolean; before?: readonly string[]; after?: readonly string[] } = {};

// A root hook: it runs before the first suite of the process boots the stack, as a declaration must.
before(() => {
  annex.ormResolved = DI.get(Orm) !== undefined;
  annex.before = typesAbove('annex', { required: true });
  // Every option is given: the stack installs the Configuration only when it boots.
  registerTenantModel(Annex, { isolation: 'row', column: 'tenant_id', rls: false });
  annex.after = typesAbove('annex', { required: true });
});

describe('a set at a row whose tenant link is missing (setsWithin fails closed)', function () {
  this.timeout(60000);

  before(async () => {
    await authzStack();
    await everywhere(() => Contract.insert([{ Id: 31, tenant_id: 'acme', title: 'before the upgrade' }, { Id: 32, tenant_id: 'acme', title: 'before the upgrade' }]));
    // Rows written before the bridge, or by a process without it, have no tenant link.
    await dropLinks([31, 32]);
  });

  it('requires a tenant of every type whose rows are tenant rows, directly or through a NOT NULL parent', () => {
    @AccessResource('clause')
    class Clause extends ModelBase<Clause> {
      @Primary()
      public Id: number;

      @Parent('contract')
      public contract_id: number;
    }
    @AccessResource('remark')
    class Remark extends ModelBase<Remark> {
      @Primary()
      public Id: number;

      @Parent('contract', { nullable: true })
      public contract_id: number;
    }
    expect([...classesOf('clause'), ...classesOf('remark')]).to.deep.eq([Clause, Remark]);
    expect(typesAbove('contract', { required: true })).to.deep.eq([TENANT_TYPE]);
    expect(typesAbove('clause', { required: true })).to.deep.eq(['contract', TENANT_TYPE]);
    expect(typesAbove('remark', { required: true })).to.deep.eq([]);
    expect(typesAbove(TENANT_TYPE, { required: true })).to.deep.eq([]);
  });

  it('requires a tenant of a class registered as a tenant model after authz-orm built its entry', () => {
    expect(annex.ormResolved).to.eq(false);
    expect(annex.before).to.deep.eq([]);
    expect(annex.after).to.deep.eq([TENANT_TYPE]);
    expect(typesAbove('annex', { required: true })).to.deep.eq([TENANT_TYPE]);
  });

  it('refuses the set of such a row in any tenant, its own included, naming the missing link', async () => {
    for (const target of [tenantResource('globex'), tenantResource('acme')]) {
      const outcome = await grantSet(partiesOf(31), 'test.reviewer', target);
      expect(outcome).to.deep.include({ code: 'forbidden', field: 'subject.set.scope' });
      expect(outcome === 'granted' ? '' : outcome.message).to.contain('contract:31 has no tenant ancestor');
    }
  });

  it("refuses a tenant's set at such a row, naming the row", async () => {
    const outcome = await grantSet(ACME_MEMBERS, 'test.support', contract(32));
    expect(outcome).to.deep.include({ code: 'forbidden', field: 'scope' });
    expect(outcome === 'granted' ? '' : outcome.message).to.contain('contract:32 has no tenant ancestor');
  });

  it('after the rebuild of the upgrade, grants inside the tenant and refuses across it', async () => {
    const { orm } = await authzStack();
    const driver = orm.Connections.get('sqlite');
    if (driver === undefined) throw new Error('the test stack has no sqlite connection');
    await runWithPrincipal(SYSTEM, () => everywhere(() => rebuildNodes(driver, [contract(31), contract(32)])));

    expect(await grantSet(partiesOf(31), 'test.reviewer', tenantResource('acme'))).to.eq('granted');
    expect(await grantSet(ACME_MEMBERS, 'test.support', contract(32))).to.eq('granted');
    expect(await grantSet(partiesOf(31), 'test.reviewer', tenantResource('globex'))).to.deep.include({ code: 'forbidden', field: 'subject.set.scope' });
  });
});
