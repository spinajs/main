import 'mocha';
import { expect } from 'chai';
import { restore, spy } from 'sinon';
import { DI } from '@spinajs/di';
import { Connection, Model } from '@spinajs/orm';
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
  });
});
