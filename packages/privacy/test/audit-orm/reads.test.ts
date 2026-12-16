import { expect } from 'chai';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { auditReadsOf, registerAuditReads } from '@spinajs/audit-orm';
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { runInTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';

// The rules live in a module map of @spinajs/audit-orm for the whole run; dropping them keeps the other files unaudited.
import { forgetAuditReads } from '../../../audit-orm/lib/reads/rules.js';
import '../../src/audit-orm/index.js';
import { PersonalDataRegistry } from '../../src/index.js';
import { Card, Consent, GoldCard, Patron, VipPatron } from '../models/audit.js';
import { Purchase } from '../models/tenancy.js';
import { Newsletter, Order, TABLES, User } from '../models/shop.js';
import { auditOptions } from '../support/audit.js';
import { CONFIG, boot, shutdown } from '../support/db.js';
import { bootTenants } from '../support/tenants.js';

async function forgetRules(): Promise<void> {
  const registry = DI.get(PersonalDataRegistry);
  // Newsletter: the own-rule test registers its rule before boot, which may fail before the registry resolves.
  for (const model of [Newsletter, ...(registry?.personalModels().map((p) => p.model) ?? [])]) forgetAuditReads(model);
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

  it('audits every select of a personal model with no marked column', async () => {
    await boot({ ...auditOptions({ reads: true }), extra: Consent });
    expect(auditReadsOf(Consent)).to.include({ mode: 'query' });
    expect(auditReadsOf(Consent)?.columns).to.eq(undefined);
    await Consent.insert({ Id: 1, UserId: 42 });
    await Consent.query().select('UserId');
    expect(reads('consents').map((e) => e.data.columns)).to.deep.eq([['UserId']]);
  });

  it("audits a personal subclass's own columns when its base is personal too", async () => {
    await boot({ ...auditOptions({ reads: true }), extra: [Patron, VipPatron] });
    expect(auditReadsOf(Patron)?.columns).to.deep.eq(['Email']);
    expect(auditReadsOf(VipPatron)?.columns).to.deep.eq(['Email', 'Phone']);
    await VipPatron.insert({ Id: 1, Email: 'a@b.example', Phone: '555' });
    await VipPatron.query().select('Id').select('Phone');
    expect(reads('vip_patrons').map((e) => e.data.columns)).to.deep.eq([['Phone']]);
  });

  it('covers models that share one table with one rule on the base, over the columns of both', async () => {
    await boot({ ...auditOptions({ reads: true }), extra: [Card, GoldCard] });
    expect(auditReadsOf(GoldCard)).to.include({ model: 'Card' });
    expect(auditReadsOf(Card)?.columns).to.deep.eq(['Holder', 'Phone']);
    await GoldCard.insert({ Id: 1, Holder: 'Ann', Phone: '555' });
    await GoldCard.query().select('Id').select('Phone');
    expect(reads('cards').map((e) => e.data.columns)).to.deep.eq([['Phone']]);
  });

  it('records reads with the flag on when the app never resolves the registry itself', async () => {
    const options = auditOptions({ reads: true });
    const app = await createTestApp({ config: { ...CONFIG, ...options.config }, register: options.register });
    try {
      const { orm } = await migrateTestDatabase(app.container);
      await orm.Connections.get('sqlite')?.schema().createTable('orders', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        TABLES.orders(t);
      });
      await orm.reloadTableInfo();
      await Order.insert({ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 });
      await Order.where('Id', 10);
      expect(reads('orders')).to.have.length(1);
    } finally {
      // Before the dispose, while the registry still names the models whose rules it registered.
      await forgetRules();
      await app.dispose();
    }
  });

  it('records the read inside the tenant it ran in', async () => {
    await bootTenants(auditOptions({ reads: true }));
    await runInTenant('acme', async () => await Purchase.all());
    expect(reads('purchases').map((e) => [e.tenant, e.data.columns, e.data.rows])).to.deep.eq([['acme', ['ShipTo'], 1]]);
  });
});
