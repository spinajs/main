import 'mocha';
import * as chai from 'chai';
import { DI } from '@spinajs/di';
import { TenantChangeBus, runInTenant, tenantChanged } from '@spinajs/tenancy';
import type { TenantChange } from '@spinajs/tenancy';
import { QueryContext } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { TenantLifecycle, TenantModel } from '../../src/index.js';
import { clearTenants } from '../support/tenants.js';
import { bootSchemaApp } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { LcpDocument } from './support/schema-models.js';

const expect = chai.expect;

async function until(check: () => boolean, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  return check();
}

describe('tenant connections follow the tenant change bus', function () {
  this.timeout(120_000);
  let placed: SchemaApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    placed = await bootSchemaApp();
    lifecycle = await placed.app.resolve(TenantLifecycle);
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  afterEach(async () => {
    for (const tenant of ['acme', 'beta', 'gamma', 'delta']) {
      if (placed.orm.Connections.has(`lcp@${tenant}`)) await placed.orm.removeConnection(`lcp@${tenant}`);
    }
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS t_acme, t_beta, t_gamma, t_delta CASCADE', [], QueryContext.Schema);
  });

  const open = async (tenant: string): Promise<void> => {
    await runInTenant(tenant, async () => (await LcpDocument.all()).length);
  };

  it('drops the connection of a tenant another process suspended, and keeps one whose tenant only changed settings', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await lifecycle.provision({ id: 'beta', slug: 'beta', name: 'Beta' });
    await open('acme');
    await open('beta');

    // what another process's lifecycle did: the row changed, then the change was announced
    await TenantModel.update({ state: 'suspended', updated_at: DateTime.utc() }).where('id', 'acme');
    await tenantChanged('acme');
    await tenantChanged('beta');

    expect(await until(() => !placed.orm.Connections.has('lcp@acme'))).to.eq(true);
    expect(placed.orm.Connections.has('lcp@beta')).to.eq(true);
  });

  it('drops the connection of a tenant this process suspended through the lifecycle, which announces it on the bus', async () => {
    await lifecycle.provision({ id: 'gamma', slug: 'gamma', name: 'Gamma' });
    await lifecycle.provision({ id: 'delta', slug: 'delta', name: 'Delta' });
    await open('gamma');
    await open('delta');
    const received: TenantChange[] = [];
    const unsubscribe = (await DI.resolve(TenantChangeBus)).subscribe((change) => received.push(change));
    try {
      await lifecycle.suspend('gamma', 'test');

      expect(received).to.deep.include({ tenant: 'gamma' });
      expect(await until(() => !placed.orm.Connections.has('lcp@gamma'))).to.eq(true);
      expect(placed.orm.Connections.has('lcp@delta')).to.eq(true);
    } finally {
      unsubscribe();
    }
  });
});
