import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { MIGRATION_TABLE_NAME, PlacementMigrations, QueryContext } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { TenantMigrateResolveCommand } from '../../src/cli/commands/tenant-migrate-resolve.js';
import { DefaultTenantLifecycle, SchemaTenantProvisioner, TENANTS_TABLE, TenantLifecycle, TenantPlacementMigrations } from '../../src/index.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { seedLifecycle } from './support/app.js';
import { bootSchemaApp } from './support/schema-app.js';
import type { SchemaApp } from './support/schema-app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const T1 = '0123456789abcdef0123456789abcdef';

describe('migrate-up for the tenants', function () {
  this.timeout(120_000);
  let placed: SchemaApp;
  let lifecycle: TenantLifecycle;
  let placements: PlacementMigrations;

  before(async () => {
    placed = await bootSchemaApp({ migrations: { concurrency: 2 } });
    lifecycle = await placed.app.resolve(TenantLifecycle);
    placements = await DI.resolve(PlacementMigrations);
  });

  after(async () => {
    await placed?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  afterEach(async () => {
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS t_acme, t_beta, t_gamma, t_delta, t_iota, t_kappa CASCADE', [], QueryContext.Schema);
  });

  it('is what the ORM asks, and asks for nothing without a tenant scope', async () => {
    expect(placements).to.be.instanceOf(TenantPlacementMigrations);
    expect(placements.requested()).to.eq(false);
    expect(await runAcrossTenants('test', async () => placements.requested())).to.eq(true);
  });

  it('migrates every active and suspended tenant, one line each, and leaves the others', async () => {
    await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme' });
    await lifecycle.provision({ id: 'beta', slug: 'beta', name: 'Beta' });
    await lifecycle.suspend('beta', 'test');
    await seedTenant({ id: 'gamma', placement: { kind: 'schema', schema: 't_gamma' } });
    await seedLifecycle('gamma', { schemaToken: T1 });
    await new SchemaTenantProvisioner().create(placed.base, 't_gamma', 'gamma', T1);
    await seedTenant({ id: 'gone', state: 'deleting', placement: { kind: 'schema', schema: 't_gone' } });
    await seedTenant({ id: 'lost', placement: { kind: 'schema', schema: 't_lost' } });

    const report = await runAcrossTenants('release 4.1', () => placements.run());
    expect(report.aborted).to.eq(undefined);
    expect(report.outcomes.map((o) => [o.placement, o.status, o.executed])).to.deep.eq([
      ['acme', 'current', []],
      ['beta', 'current', []],
      ['gamma', 'migrated', ['LcpDocuments_2026_12_01_00_00_01']],
      ['lost', 'failed', []],
    ]);
    expect(report.outcomes[3].error).to.be.a('string').and.not.eq('');
  });

  it('migrates the one tenant of a --tenant scope', async () => {
    await seedTenant({ id: 'delta', placement: { kind: 'schema', schema: 't_delta' } });
    await seedLifecycle('delta', { schemaToken: T1 });
    await new SchemaTenantProvisioner().create(placed.base, 't_delta', 'delta', T1);
    const report = await runInTenant('delta', () => placements.run());
    expect(report.outcomes.map((o) => [o.placement, o.status])).to.deep.eq([['delta', 'migrated']]);
  });

  it('migrates no tenant when one row of the tenant table cannot be read, and names it', async () => {
    await lifecycle.provision({ id: 'iota', slug: 'iota', name: 'Iota' });
    await seedTenant({ id: 't9' });
    await placed.base.executeOnDb(`UPDATE ${TENANTS_TABLE} SET placement = '[]' WHERE id = 't9'`, [], QueryContext.Update);

    const report = await runAcrossTenants('release 4.1', () => placements.run());
    expect(report.outcomes).to.deep.eq([]);
    expect(report.aborted).to.include('tenant "t9" has unreadable placement (an array)');
  });

  it('resolves a migration of one tenant schema and refuses a name that is not a PerPlacement migration', async () => {
    await lifecycle.provision({ id: 'kappa', slug: 'kappa', name: 'Kappa' });
    const defaults = lifecycle instanceof DefaultTenantLifecycle ? lifecycle : undefined;
    if (defaults === undefined) throw new Error('the lifecycle is not the default one');
    await expect(defaults.resolveMigration('kappa', 'LcpShared_2026_12_01_00_00_00', 'applied')).to.be.rejectedWith(InvalidArgument, 'is not a PerPlacement migration of this application');
    // Not a failed migration: the service of the tenant schema's tracking table refuses it, so the call reached that table.
    await expect(defaults.resolveMigration('kappa', 'LcpDocuments_2026_12_01_00_00_01', 'applied')).to.be.rejectedWith(Error);
  });

  it('tenant:migrate-resolve records a FAILED migration of one tenant schema as rolled back or applied, and leaves the other tenants', async () => {
    await lifecycle.provision({ id: 'kappa', slug: 'kappa', name: 'Kappa' });
    await lifecycle.provision({ id: 'iota', slug: 'iota', name: 'Iota' });
    for (const schema of ['t_kappa', 't_iota']) {
      await placed.base.executeOnDb(`UPDATE ${schema}.${MIGRATION_TABLE_NAME} SET "FinishedAt" = NULL, "Logs" = 'boom' WHERE "Migration" = 'LcpDocuments_2026_12_01_00_00_01'`, [], QueryContext.Update);
    }
    const lines: string[] = [];
    const command = Object.assign(new TenantMigrateResolveCommand(), { Print: (line: string) => void lines.push(line) });

    await command.execute('kappa', 'LcpDocuments_2026_12_01_00_00_01', { rolledBack: true });

    expect(lines).to.deep.eq(['kappa: LcpDocuments_2026_12_01_00_00_01 is recorded as rolled back']);
    const read = async (schema: string): Promise<unknown> => {
      const rows: { Logs: string | null; RolledBackAt: unknown }[] = await placed.base.executeOnDb(`SELECT "Logs", "RolledBackAt" FROM ${schema}.${MIGRATION_TABLE_NAME} WHERE "Migration" = 'LcpDocuments_2026_12_01_00_00_01'`, [], QueryContext.Select);
      return rows.map((r) => [r.Logs, r.RolledBackAt !== null]);
    };
    expect(await read('t_kappa')).to.deep.eq([[null, true]]);
    expect(await read('t_iota')).to.deep.eq([['boom', false]]);

    await command.execute('iota', 'LcpDocuments_2026_12_01_00_00_01', { applied: true });

    expect(lines.pop()).to.eq('iota: LcpDocuments_2026_12_01_00_00_01 is recorded as applied');
    const finished = async (schema: string): Promise<unknown> => {
      const rows: { FinishedAt: unknown; RolledBackAt: unknown }[] = await placed.base.executeOnDb(`SELECT "FinishedAt", "RolledBackAt" FROM ${schema}.${MIGRATION_TABLE_NAME} WHERE "Migration" = 'LcpDocuments_2026_12_01_00_00_01'`, [], QueryContext.Select);
      return rows.map((r) => [r.FinishedAt !== null, r.RolledBackAt !== null]);
    };
    expect(await finished('t_iota')).to.deep.eq([[true, false]]);
    expect(await finished('t_kappa')).to.deep.eq([[false, true]]);
  });
});
