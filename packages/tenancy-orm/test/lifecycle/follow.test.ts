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
    for (const tenant of ['acme', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']) {
      if (placed.orm.Connections.has(`lcp@${tenant}`)) await placed.orm.removeConnection(`lcp@${tenant}`);
    }
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS t_acme, t_beta, t_gamma, t_delta, t_epsilon, t_zeta CASCADE', [], QueryContext.Schema);
  });

  const open = async (tenant: string): Promise<void> => {
    await runInTenant(tenant, async () => (await LcpDocument.all()).length);
  };

  it('drops the connections of a tenant another process is deleting, deleted or moved, and keeps those of one it suspended, set back to provisioning or only changed settings', async () => {
    const tenants = ['acme', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
    for (const id of tenants) await lifecycle.provision({ id, slug: id, name: id });
    for (const id of tenants) await open(id);

    // what another process did: the row changed, then the change was announced
    await TenantModel.update({ state: 'suspended', updated_at: DateTime.utc() }).where('id', 'acme');
    await TenantModel.update({ state: 'provisioning', updated_at: DateTime.utc() }).where('id', 'beta');
    await TenantModel.update({ state: 'deleting', updated_at: DateTime.utc() }).where('id', 'delta');
    await TenantModel.update({ state: 'deleted', updated_at: DateTime.utc() }).where('id', 'epsilon');
    const moved = await TenantModel.where('id', 'zeta').first();
    if (!moved) throw new Error('zeta was not provisioned');
    moved.placement = { kind: 'schema', schema: 't_zeta_moved' };
    await moved.update();
    // The kept tenants first: their checks are read before the dropped ones', so they are decided once those are closed.
    for (const id of tenants) await tenantChanged(id);

    expect(await until(() => ['delta', 'epsilon', 'zeta'].every((id) => !placed.orm.Connections.has(`lcp@${id}`)))).to.eq(true);
    expect(['acme', 'beta', 'gamma'].filter((id) => placed.orm.Connections.has(`lcp@${id}`))).to.deep.eq(['acme', 'beta', 'gamma']);
  });

  it('drops the connection of a tenant whose row another process removed', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'acme' });
    await open('acme');

    await TenantModel.destroy().where('id', 'acme');
    await tenantChanged('acme');

    expect(await until(() => !placed.orm.Connections.has('lcp@acme'))).to.eq(true);
  });

  it('drops the connection of a tenant this process suspended through the lifecycle, which also announces it on the bus', async () => {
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
