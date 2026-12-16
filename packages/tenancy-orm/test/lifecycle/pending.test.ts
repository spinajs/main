import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueryContext } from '@spinajs/orm';
import { TenantUnavailable, runInTenant } from '@spinajs/tenancy';

import { SchemaTenantProvisioner, TenantLifecycle } from '../../src/index.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { seedLifecycle } from './support/app.js';
import { bootSchemaApp } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { LcpDocument } from './support/schema-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const T1 = '0123456789abcdef0123456789abcdef';

describe('a tenant whose schema misses a migration (tenancy.migrations.onPending)', function () {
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
    placed.app.config.set(['tenancy', 'migrations', 'onPending'], 'reject');
  });

  afterEach(async () => {
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS t_acme, t_beta, t_gamma, t_delta CASCADE', [], QueryContext.Schema);
  });

  // A schema with the table but nothing recorded: what a tenant migrated by other means, or before a new migration, looks like.
  async function unrecorded(id: string): Promise<void> {
    await seedTenant({ id, placement: { kind: 'schema', schema: `t_${id}` } });
    await seedLifecycle(id, { schemaToken: T1 });
    await new SchemaTenantProvisioner().create(placed.base, `t_${id}`, id, T1);
    await lifecycle.migrate(id);
    await seedLifecycle(id, { schemaToken: T1 });
  }

  it('refuses the tenant with reject (the default), until it is migrated', async () => {
    await unrecorded('acme');
    const refused: unknown = await runInTenant('acme', async () => await LcpDocument.all()).catch((err: unknown) => err);
    expect(refused).to.be.instanceOf(TenantUnavailable);
    expect(refused).to.include({ reason: 'inactive' });
    expect(refused instanceof Error ? refused.message : '').to.include('tenant "acme" misses 1 migration(s) of its schema (LcpDocuments_2026_12_01_00_00_01)');

    await lifecycle.migrate('acme');
    expect(await runInTenant('acme', async () => (await LcpDocument.all()).length)).to.eq(0);
  });

  it('refuses with tenancy.migrations not configured (reject is the default)', async () => {
    placed.app.config.set(['tenancy', 'migrations'], {});
    await unrecorded('delta');
    const refused: unknown = await runInTenant('delta', async () => await LcpDocument.all()).catch((err: unknown) => err);
    expect(refused).to.be.instanceOf(TenantUnavailable);
    expect(refused instanceof Error ? refused.message : '').to.include('misses 1 migration(s)');
  });

  it('serves the tenant with serve', async () => {
    placed.app.config.set(['tenancy', 'migrations', 'onPending'], 'serve');
    await unrecorded('beta');
    expect(await runInTenant('beta', async () => (await LcpDocument.all()).length)).to.eq(0);
  });

  it('serves a tenant that provisioning migrated', async () => {
    await lifecycle.provision({ id: 'gamma', slug: 'gamma', name: 'Gamma' });
    expect(await runInTenant('gamma', async () => (await LcpDocument.all()).length)).to.eq(0);
  });
});
