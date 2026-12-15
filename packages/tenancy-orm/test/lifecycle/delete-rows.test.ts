import 'mocha';
import { expect } from 'chai';
import { DeleteQueryBuilder, Orm, QueryMiddleware } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TestApp } from '@spinajs/testing';

import { tenantDataPlan } from '../../src/index.js';
import { deleteTenantRows } from '../../src/lifecycle/delete.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';
import { LcCustomer, LcOrder, LcOrderLine } from './support/models.js';

/** Puts a delete into the all-tenants scope, where TenantScopeMiddleware adds no tenant condition. */
class MarkAcross extends QueryMiddleware {
  public static on = false;
  public order = 10;

  public beforeQueryExecution(query: QueryBuilder): void {
    if (MarkAcross.on && query instanceof DeleteQueryBuilder) query.acrossTenants('test');
  }
}

describe('deleteTenantRows', function () {
  this.timeout(60_000);
  let app: TestApp;

  before(async () => {
    app = await bootRowApp({}, (c) => c.register(MarkAcross).as(QueryMiddleware));
  });

  after(async () => {
    await app?.dispose();
  });

  it('names the tenant itself, so a statement that reaches the all-tenants scope keeps every other tenant', async () => {
    await clearTenants();
    await runAcrossTenants('test cleanup', async () => {
      for (const model of [LcOrderLine, LcOrder, LcCustomer]) await model.destroy().where(true).acrossTenants('test cleanup');
    });
    await seedTenant({ id: 'acme', state: 'suspended' });
    await seedTenant({ id: 'globex' });
    for (const id of ['acme', 'globex']) await runInTenant(id, () => LcCustomer.insert({ name: `${id} customer`, country_id: null }));
    const model = tenantDataPlan(await app.resolve(Orm)).deleteOrder.find((m) => m.model === LcCustomer);
    if (model === undefined) throw new Error('no LcCustomer in the plan');
    MarkAcross.on = true;
    try {
      await runInTenant('acme', () => deleteTenantRows(model, 'acme'));
    } finally {
      MarkAcross.on = false;
    }
    expect(await runInTenant('globex', async () => (await LcCustomer.all()).length)).to.eq(1);
  });
});
