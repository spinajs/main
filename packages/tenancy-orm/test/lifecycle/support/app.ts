import '@spinajs/log';
import '@spinajs/orm-sqlite';
import type { IContainer } from '@spinajs/di';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
// registers the configuration schema, the query middleware and the lifecycle before the Orm resolves
import { TENANTS_TABLE } from '../../../src/index.js';
import type { TenantLifecycleState } from '../../../src/index.js';
import { tenancyDriver } from '../../../src/lifecycle/record.js';
import { SRC_MIGRATION_DIRS } from '../../support/migrations.js';
import './models.js';

export const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const sqlite = (filename: string) => ({ Driver: 'orm-driver-sqlite', Filename: filename, Name: 'lc', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } });

function createRowApp(filename: string, tenancy: Record<string, unknown>, register?: (container: IContainer) => void): Promise<TestApp> {
  return createTestApp({
    config: { logger: SILENT, system: { dirs: SRC_MIGRATION_DIRS }, db: { DefaultConnection: 'lc', Connections: [sqlite(filename)], Aliases: { tenancy: 'lc' } }, tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, lifecycle: { drainMs: 0 }, ...tenancy } },
    ...(register === undefined ? {} : { register }),
  });
}

/** sqlite in memory, or in `filename`, on the connection `lc`, which also holds the tenant table; `tenancy` is laid over the suite's. */
export async function bootRowApp(tenancy: Record<string, unknown> = {}, register?: (container: IContainer) => void, filename = ':memory:'): Promise<TestApp> {
  const app = await createRowApp(filename, tenancy, register);

  try {
    await migrateTestDatabase(app.container);
  } catch (err) {
    await app.dispose();
    throw err;
  }

  return app;
}

/**
 * An app on the file database a bootRowApp() before it migrated, as `migrate-up` runs before an application starts:
 * its Orm resolves, after the migration check, only when something resolves it.
 */
export function bootMigratedApp(filename: string, register?: (container: IContainer) => void): Promise<TestApp> {
  return createRowApp(filename, {}, register);
}

export async function leaseColumns(id: string): Promise<Record<string, unknown>> {
  const rows: unknown = await (await tenancyDriver()).select().from(TENANTS_TABLE).columns(['lifecycle_owner', 'lifecycle_until', 'lifecycle_epoch', 'suspension']).where('id', id);
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  if (first === null || typeof first !== 'object') throw new Error(`no row ${id}`);
  return { ...first };
}

/** Writes a lifecycle record past the lease, as a process that died or an older version left it. */
export async function seedLifecycle(id: string, state: TenantLifecycleState): Promise<void> {
  await (await tenancyDriver()).update().in(TENANTS_TABLE).update({ lifecycle: JSON.stringify(state) }).where('id', id);
}
