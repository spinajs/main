import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, SchemaTenantProvisioner, TenantLifecycle, TenantModel, TenantProvisioner } from '../../src/index.js';
import type { ProvisionPlan } from '../../src/index.js';
import type { LifecycleLease } from '../../src/lifecycle/lease.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { seedLifecycle } from './support/app.js';
import { bootSchemaApp, tablesOf } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';
import { LcpDocument } from './support/schema-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const T1 = '0123456789abcdef0123456789abcdef';
const T2 = 'fedcba9876543210fedcba9876543210';
const SCHEMAS = ['t_acme', 't_beta', 'customer_gamma', 't_eps', 't_mu', 't_kappa', 't_nu', 't_xi', 't_zeta', 't_eta', 't_pi'];

/** Creates the schema, then dies before the step is written down: what a process killed at that point leaves. */
class Killed extends SchemaTenantProvisioner {
  public static kills = 0;

  public override async create(driver: OrmDriver, schema: string, tenant: string, token: string): Promise<void> {
    await super.create(driver, schema, tenant, token);
    if (Killed.kills === 0) return;
    Killed.kills -= 1;
    throw new Error('killed after the schema was created');
  }
}

describe('provisioning a schema-mode tenant', function () {
  this.timeout(120_000);
  let placed: SchemaApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    placed = await bootSchemaApp({}, (c) => c.register(Killed).as(TenantProvisioner));
    lifecycle = await placed.app.resolve(TenantLifecycle);
  });

  after(async () => {
    // the PGlite instance is shared by every file of the mocha process
    for (const schema of SCHEMAS) await placed?.base.executeOnDb(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`, [], QueryContext.Schema);
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    Killed.kills = 0;
  });

  it('creates the schema and its tables before the tenant is active, and serves the tenant from it', async () => {
    const acme = await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });

    expect(acme).to.deep.include({ state: 'active', placement: { kind: 'schema', schema: 't_acme' } });
    expect(await tablesOf(placed.base, 't_acme')).to.include('lcp_document');
    expect((await requireRow('acme')).lifecycleRecord().migrated).to.deep.eq(['LcpDocuments_2026_12_01_00_00_01']);
    await runInTenant('acme', async () => {
      await LcpDocument.insert({ Id: 1, title: 'contract' });
    });
    expect(await runInTenant('acme', async () => (await LcpDocument.all()).map((d) => d.title))).to.deep.eq(['contract']);
  });

  it('completes on retry a provisioning killed between "placement created" and "migrated"', async () => {
    Killed.kills = 1;
    await expect(lifecycle.provision({ id: 'beta', slug: 'beta', name: 'Beta' })).to.be.rejectedWith(Error, 'killed after the schema was created');

    const half = await requireRow('beta');
    expect(half.state).to.eq('provisioning');
    expect(half.lifecycleRecord().operation).to.deep.include({ done: ['record'] });
    expect(await tablesOf(placed.base, 't_beta')).to.deep.eq([]);

    expect((await lifecycle.provision({ id: 'beta', slug: 'beta', name: 'Beta' })).state).to.eq('active');
    expect(await tablesOf(placed.base, 't_beta')).to.include('lcp_document');
  });

  it('takes an explicit schema, and refuses one that is taken or that PostgreSQL would need quoted', async () => {
    expect((await lifecycle.provision({ id: 'gamma', slug: 'gamma', name: 'Gamma', placement: { kind: 'schema', schema: 'customer_gamma' } })).placement).to.deep.eq({ kind: 'schema', schema: 'customer_gamma' });
    await expect(lifecycle.provision({ id: 'delta', slug: 'delta', name: 'Delta', placement: { kind: 'schema', schema: 'customer_gamma' } })).to.be.rejectedWith(ResourceDuplicated, 'is the placement of tenant "gamma"');
    await expect(lifecycle.provision({ id: 'delta', slug: 'delta', name: 'Delta', placement: { kind: 'schema', schema: 'Customer Delta' } })).to.be.rejectedWith(InvalidArgument, 'is not a schema name a tenant can have');
  });

  it('checks the schema again once its row is written: of two provisionings that chose one schema, the later stops', async () => {
    class ChosenMeanwhile extends DefaultTenantLifecycle {
      protected override async insertProvisioning(plan: ProvisionPlan): Promise<void> {
        await super.insertProvisioning(plan);
        await seedTenant({ id: 'omicron', placement: { kind: 'schema', schema: 't_pi' } });
      }
    }
    await expect(new ChosenMeanwhile().provision({ id: 'pi', slug: 'pi', name: 'Pi' })).to.be.rejectedWith(ResourceDuplicated, 'the schema "t_pi" is the placement of tenant "omicron"');
    expect(await new SchemaTenantProvisioner().owner(placed.base, 't_pi')).to.eq(undefined);
  });

  it('refuses a schema that exists before the tenant, and writes no row for it', async () => {
    await placed.base.executeOnDb('CREATE SCHEMA reporting', [], QueryContext.Schema);
    await expect(lifecycle.provision({ id: 'rho', slug: 'rho', name: 'Rho', placement: { kind: 'schema', schema: 'reporting' } })).to.be.rejectedWith(ResourceDuplicated, 'the schema "reporting" exists on connection lcp');
    expect(await TenantModel.where('id', 'rho').first()).to.eq(undefined);
    await placed.base.executeOnDb('DROP SCHEMA reporting CASCADE', [], QueryContext.Schema);
  });

  it('migrates one tenant: what its schema misses, then nothing', async () => {
    await seedTenant({ id: 'eps', placement: { kind: 'schema', schema: 't_eps' } });
    await seedLifecycle('eps', { schemaToken: T1 });
    await new SchemaTenantProvisioner().create(placed.base, 't_eps', 'eps', T1);

    expect(await lifecycle.migrate('eps')).to.deep.eq({ tenant: 'eps', status: 'migrated', schema: 't_eps', executed: ['LcpDocuments_2026_12_01_00_00_01'] });
    expect(await lifecycle.migrate('eps')).to.deep.eq({ tenant: 'eps', status: 'current', schema: 't_eps', executed: [] });
    expect((await requireRow('eps')).lifecycleRecord().migrated).to.deep.eq(['LcpDocuments_2026_12_01_00_00_01']);
  });

  it('records the token before the schema exists, and marks the schema with it', async () => {
    await lifecycle.provision({ id: 'mu', slug: 'mu', name: 'Mu' });
    const token = (await requireRow('mu')).lifecycleRecord().schemaToken;
    expect(token).to.match(/^[0-9a-f]{32}$/);
    expect(await new SchemaTenantProvisioner().owner(placed.base, 't_mu')).to.deep.eq({ tenant: 'mu', token, deleted: false });
  });

  it('never adopts a schema left without its mark, and finishes once the operator marked it (a crash between CREATE and COMMENT)', async () => {
    await seedTenant({ id: 'kappa', slug: 'kappa', name: 'Kappa', state: 'provisioning', placement: { kind: 'schema', schema: 't_kappa' } });
    await seedLifecycle('kappa', { operation: { kind: 'provision', done: ['record'], startedAt: '2026-12-01T00:00:00.000Z' }, schemaToken: T1 });
    await placed.base.executeOnDb('CREATE SCHEMA t_kappa', [], QueryContext.Schema);
    await placed.base.executeOnDb('CREATE TABLE t_kappa.other_data (id int)', [], QueryContext.Schema);

    const input = { id: 'kappa', slug: 'kappa', name: 'Kappa', placement: { kind: 'schema' as const, schema: 't_kappa' } };
    await expect(lifecycle.provision(input)).to.be.rejectedWith(ResourceDuplicated, `COMMENT ON SCHEMA "t_kappa" IS 'spinajs:tenant:kappa:${T1}'`);
    expect((await requireRow('kappa')).state).to.eq('provisioning');
    expect(await tablesOf(placed.base, 't_kappa')).to.deep.eq(['other_data']);

    // the operator looked, found it is this provisioning's schema, and marked it
    await placed.base.executeOnDb(`COMMENT ON SCHEMA t_kappa IS 'spinajs:tenant:kappa:${T1}'`, [], QueryContext.Schema);
    expect((await lifecycle.provision(input)).state).to.eq('active');
    expect(await tablesOf(placed.base, 't_kappa')).to.include('lcp_document');
  });

  it('checks the state and the mark under the lease before it migrates', async () => {
    await seedTenant({ id: 'nu', placement: { kind: 'schema', schema: 't_nu' } });
    await seedLifecycle('nu', { schemaToken: T1 });
    // another installation's schema with the same id: the right id, another row's token
    await new SchemaTenantProvisioner().create(placed.base, 't_nu', 'nu', T2);
    await expect(lifecycle.migrate('nu')).to.be.rejectedWith(InvalidOperation, 'the schema "t_nu" is not marked for this row of tenant "nu"');
    expect(await tablesOf(placed.base, 't_nu')).to.deep.eq([]);

    // a deletion claimed the tenant between migrate()'s first read and its lease
    class DeletedMeanwhile extends DefaultTenantLifecycle {
      protected override async leased<T>(id: string, fn: (lease: LifecycleLease) => Promise<T>): Promise<T> {
        await TenantModel.update({ state: 'deleting' }).where('id', id);
        return super.leased(id, fn);
      }
    }
    await seedTenant({ id: 'xi', placement: { kind: 'schema', schema: 't_xi' } });
    await seedLifecycle('xi', { schemaToken: T1 });
    await new SchemaTenantProvisioner().create(placed.base, 't_xi', 'xi', T1);
    await expect(new DeletedMeanwhile().migrate('xi')).to.be.rejectedWith(InvalidOperation, 'a tenant on its way out is not migrated');
    expect(await tablesOf(placed.base, 't_xi')).to.deep.eq([]);
  });

  it('closes the connections of a tenant it suspends, and only of that tenant', async () => {
    await lifecycle.provision({ id: 'zeta', slug: 'zeta', name: 'Zeta' });
    await lifecycle.provision({ id: 'eta', slug: 'eta', name: 'Eta' });
    await runInTenant('zeta', async () => (await LcpDocument.all()).length);
    await runInTenant('eta', async () => (await LcpDocument.all()).length);
    expect(placed.orm.Connections.has('lcp@zeta')).to.eq(true);

    await lifecycle.suspend('zeta', 'test');
    expect(placed.orm.Connections.has('lcp@zeta')).to.eq(false);
    expect(placed.orm.Connections.has('lcp@eta')).to.eq(true);
    // A refused suspension releases nothing: eta's connection is open while its suspension is refused.
    await TenantModel.update({ state: 'suspended' }).where('id', 'eta');
    await expect(lifecycle.suspend('eta', 'again')).to.be.rejectedWith(InvalidOperation, 'is already suspended');
    expect(placed.orm.Connections.has('lcp@eta')).to.eq(true);
  });
});
