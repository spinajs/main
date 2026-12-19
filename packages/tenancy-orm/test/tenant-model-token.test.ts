import 'mocha';
import { expect } from 'chai';
import { restore, spy } from 'sinon';
import { DI } from '@spinajs/di';
import { Connection, Model } from '@spinajs/orm';
import type { TenantRecord } from '@spinajs/tenancy';
import type { TestApp } from '@spinajs/testing';
import { DbTenantRegistry, TENANCY_CONNECTION, TENANTS_TABLE, TENANT_MODEL, TenantModel, TenantStateService } from '../src/index.js';
import { requireRow } from '../src/lifecycle/record.js';
import { bootApp } from './support/app.js';
import { clearTenants, seedTenant } from './support/tenants.js';

@Connection(TENANCY_CONNECTION)
@Model(TENANTS_TABLE)
class BrandedTenant extends TenantModel {
  public label(): string {
    return `${this.name} (${this.slug})`;
  }

  public override toRecord(): TenantRecord {
    const record = super.toRecord();
    return Object.freeze({ ...record, settings: Object.freeze({ ...record.settings, label: this.label() }) });
  }
}

describe('TENANT_MODEL', function () {
  this.timeout(30_000);

  it('is TenantModel unless the application registers another class', () => {
    expect(DI.resolve(TENANT_MODEL)).to.eq(TenantModel);
  });

  describe('with an extended model registered', () => {
    let app: TestApp;

    // Registered inside the app's boot: dispose() restores the root container as it was before, so a registration made
    // before bootApp() would outlive the suite.
    before(async () => {
      app = await bootApp({ registry: 'DbTenantRegistry' }, () => {
        DI.register(() => BrandedTenant).asToken(TENANT_MODEL);
      });
    });

    after(async () => {
      await app?.dispose();
    });

    beforeEach(async () => {
      await clearTenants();
      await seedTenant({ id: 't1', slug: 'acme', name: 'Acme' });
    });

    afterEach(() => restore());

    // A base-class case: it sits in the booted suite because constructing a model needs the Orm.
    it('refuses a row whose state it does not know', () => {
      const row = new TenantModel({ id: 't9', slug: 'x', name: 'X', state: 'gone' as never, domains: [], placement: null, settings: {} });
      expect(() => row.toRecord()).to.throw('tenancy-orm: tenant "t9" has the unknown state "gone"');
    });

    it('is the class the registry queries', async () => {
      const where = spy(BrandedTenant, 'where');
      const registry = await app.resolve(DbTenantRegistry);
      expect((await registry.get('t1'))?.slug).to.eq('acme');
      expect(where.called).to.eq(true);
    });

    it('is the class of the rows the services read and write', async () => {
      const row = await requireRow('t1');
      expect(row).to.be.instanceOf(BrandedTenant);
      expect((row as BrandedTenant).label()).to.eq('Acme (acme)');

      const update = spy(BrandedTenant, 'update');
      await (await app.resolve(TenantStateService)).transition('t1', 'suspended');
      expect(update.called).to.eq(true);
    });

    it('is the class a resume and a suspension write through', async () => {
      const states = await app.resolve(TenantStateService);
      await states.transition('t1', 'suspended');
      const update = spy(BrandedTenant, 'update');
      await states.transition('t1', 'active');
      expect(update.callCount).to.eq(1);

      const row = await requireRow('t1');
      expect(await row.writeSuspension('suspended', { reason: 'billing', at: '2026-12-16T00:00:00.000Z' })).to.eq(true);
      expect(update.callCount).to.eq(2);
    });

    it('is the class an activation writes through', async () => {
      await seedTenant({ id: 't2', state: 'provisioning' });
      const update = spy(BrandedTenant, 'update');
      expect(await (await requireRow('t2')).writeActivation()).to.eq(true);
      expect(update.callCount).to.eq(1);
    });

    it('hands out the record the model builds, an override included', async () => {
      const registry = await app.resolve(DbTenantRegistry);
      const record = await registry.get('t1');
      expect(record?.settings.label).to.eq('Acme (acme)');
      expect(Object.isFrozen(record?.settings)).to.eq(true);
    });
  });
});
