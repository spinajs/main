import 'mocha';
import { expect } from 'chai';
import { Orm } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';

import { tenantDataPlan } from '../../src/index.js';
import type { TenantDataModel } from '../../src/index.js';
import { deletionOrder } from '../../src/lifecycle/walker.js';
import { bootRowApp } from './support/app.js';
import { LcCustomer } from './support/models.js';

const fake = (name: string): TenantDataModel => ({ model: LcCustomer, name, table: name, isolation: 'row' });

describe('the relation walker', function () {
  this.timeout(30_000);
  let app: TestApp;

  before(async () => {
    app = await bootRowApp();
  });

  after(async () => {
    await app?.dispose();
  });

  it('lists the tenant models parents first, deletes children first, and notes a shared model that points at one', async () => {
    const plan = tenantDataPlan(await app.resolve(Orm));
    expect(plan.models.map((m) => m.name)).to.deep.eq(['LcCustomer', 'LcOrder', 'LcMemo', 'LcOrderLine']);
    expect(plan.deleteOrder.map((m) => m.name)).to.deep.eq(['LcOrderLine', 'LcMemo', 'LcOrder', 'LcCustomer']);
    expect(plan.cycle).to.deep.eq([]);
    expect(plan.notes).to.deep.eq(['LcAuditNote points at the tenant model LcOrder (LcAuditNote.Order); its rows outlive the tenant']);
  });

  it('finds a cycle instead of an order', () => {
    const [a, b, c] = [fake('A'), fake('B'), fake('C')];
    const references = new Map<TenantDataModel, Set<TenantDataModel>>([
      [a, new Set([b])],
      [b, new Set([a])],
      [c, new Set([a])],
    ]);
    expect(deletionOrder([a, b, c], references)).to.deep.eq({ order: [c], cycle: ['A', 'B'] });
  });
});
