import { expect } from 'chai';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { auditReadsOf, registerAuditReads } from '@spinajs/audit-orm';
import { DI } from '@spinajs/di';
import { runInTenant } from '@spinajs/tenancy';

// The rules live in a module map of @spinajs/audit-orm for the whole run; dropping them keeps the other files unaudited.
import { forgetAuditReads } from '../../../audit-orm/lib/reads/rules.js';
import '../../src/audit-orm/index.js';
import { PersonalDataRegistry } from '../../src/index.js';
import { Purchase } from '../models/tenancy.js';
import { Newsletter, Order, User } from '../models/shop.js';
import { auditOptions } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';
import { bootTenants } from '../support/tenants.js';

async function forgetRules(): Promise<void> {
  const registry = DI.get(PersonalDataRegistry);
  for (const personal of registry?.personalModels() ?? []) forgetAuditReads(personal.model);
  await shutdown();
}

const reads = (table: string) => MemoryAuditStore.events('default').filter((e) => e.kind === 'read' && e.action === `${table}.read`);

describe('privacy/audit-orm: personal columns are audited reads', function () {
  this.timeout(30000);

  afterEach(forgetRules);

  it('registers a query rule over the personal columns of every personal model, and a select records one read event', async () => {
    await boot(auditOptions({ reads: true }));
    expect(auditReadsOf(Order)).to.include({ mode: 'query', trail: 'default', onFailure: 'reject' });
    expect(auditReadsOf(Order)?.columns).to.deep.eq(['DeliveryAddress']);
    expect(auditReadsOf(User)?.columns).to.deep.eq(['Email', 'Name']);
    await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
    await Order.insert({ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 });
    await Order.where('Id', 10);
    expect(reads('orders').map((e) => [e.data.columns, e.data.rows])).to.deep.eq([[['DeliveryAddress'], 1]]);
    await Order.query().select('Id').select('Amount');
    expect(reads('orders')).to.have.length(1);
  });

  it("keeps a model's own read rule", async () => {
    registerAuditReads(Newsletter, { mode: 'row' });
    await boot(auditOptions({ reads: true }));
    expect(auditReadsOf(Newsletter)).to.include({ mode: 'row' });
    expect(auditReadsOf(Newsletter)?.columns).to.eq(undefined);
  });

  it('registers nothing with privacy.audit.reads off', async () => {
    await boot(auditOptions());
    expect([auditReadsOf(Order), auditReadsOf(User)]).to.deep.eq([undefined, undefined]);
  });

  it('records the read inside the tenant it ran in', async () => {
    await bootTenants(auditOptions({ reads: true }));
    await runInTenant('acme', async () => await Purchase.all());
    expect(reads('purchases').map((e) => [e.tenant, e.data.columns, e.data.rows])).to.deep.eq([['acme', ['ShipTo'], 1]]);
  });
});
