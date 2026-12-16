import '@spinajs/log';
import '@spinajs/orm-sqlite';
import '@spinajs/orm-pglite';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
// registers the configuration schema and the query middleware before the Orm resolves
import { recordProcessBridges } from '../../src/index.js';
import { SRC_MIGRATION_DIRS } from './migrations.js';
import { TestTenantModels } from './tenant-models.js';
import './models.js';

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const SQLITE = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } };

/**
 * One ORM over sqlite `:memory:`, migrated by `migrateTestDatabase()`. `tenancy` is the suite's `tenancy` configuration;
 * `declare` makes the declarations the Orm must see while it boots.
 */
export async function bootApp(tenancy?: Record<string, unknown>, declare?: (models: TestTenantModels) => void): Promise<TestApp> {
  const app = await createTestApp({
    config: { logger: SILENT, system: { dirs: SRC_MIGRATION_DIRS }, db: { DefaultConnection: 'sqlite', Connections: [SQLITE], Aliases: { tenancy: 'default' } }, ...(tenancy ? { tenancy } : {}) },
    register: (container) => declare?.(container.resolve(TestTenantModels)),
  });

  try {
    await migrateTestDatabase(app.container);
    // The Orm resolved before the migrations, so its write of the bridges other files registered failed. Written now,
    // it is not retried in the background at a later tenant entry, inside a test that counts statements.
    await recordProcessBridges();
  } catch (err) {
    await app.dispose();
    throw err;
  }

  return app;
}

const PGLITE = { Driver: 'orm-driver-pglite', Filename: ':memory:', Name: 'pglite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } };

/** The same app on an in-memory PGlite database. */
export async function bootPgliteApp(): Promise<TestApp> {
  const app = await createTestApp({
    // InvoiceView maps INVOICE, which PostgreSQL keeps apart from invoice, so the boot check of model tables is off.
    config: { logger: SILENT, system: { dirs: SRC_MIGRATION_DIRS }, db: { DefaultConnection: 'pglite', StrictTableCheck: false, Connections: [PGLITE], Aliases: { tenancy: 'default' } } },
  });

  try {
    await migrateTestDatabase(app.container);
    await recordProcessBridges();
  } catch (err) {
    await app.dispose();
    throw err;
  }

  return app;
}
