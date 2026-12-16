import '@spinajs/log';
import type { IContainer } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import '../../../src/index.js';
import './schema-models.js';
import { SILENT } from './app.js';

export interface SchemaApp {
  readonly app: TestApp;
  readonly orm: Orm;
  /** The base connection `lcp`: one schema of the process-wide PGlite instance. */
  readonly base: PgliteOrmDriver;
  dispose(): Promise<void>;
}

/** PGlite on the connection `lcp`, migrated, with the tenant table on it and one schema-mode model. */
export async function bootSchemaApp(tenancy: Record<string, unknown> = {}, register?: (container: IContainer) => void): Promise<SchemaApp> {
  const db = await createTestDatabase({ connection: 'lcp' });
  const app = await createTestApp({
    config: {
      logger: SILENT,
      db: { DefaultConnection: 'lcp', StrictTableCheck: false, Connections: [db.config], Aliases: { tenancy: 'lcp' } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, lifecycle: { drainMs: 0 }, ...tenancy },
    },
    register: (c) => {
      c.register(PgliteOrmDriver).as('orm-driver-pglite');
      register?.(c);
    },
  });

  const dispose = async (): Promise<void> => {
    await app.dispose();
    await db.dispose();
  };

  try {
    const orm = await db.migrate(app.container);
    const base = orm.Connections.get('lcp');
    if (!(base instanceof PgliteOrmDriver)) throw new Error('the test database is not a PGlite connection');
    return { app, orm, base, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}

/** The names of the tables of `schema`. */
export async function tablesOf(base: PgliteOrmDriver, schema: string): Promise<string[]> {
  const rows: unknown = await base.executeOnDb(`SELECT table_name FROM information_schema.tables WHERE table_schema = '${schema}' ORDER BY table_name`, [], QueryContext.Select);
  return Array.isArray(rows) ? rows.map((row: unknown) => (row !== null && typeof row === 'object' && 'table_name' in row ? String(row.table_name) : '')) : [];
}
