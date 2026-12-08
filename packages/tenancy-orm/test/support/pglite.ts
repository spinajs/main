import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { QueryContext } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
// registers the configuration schema, the query middleware and the connection router before the Orm resolves
import '../../src/index.js';
import './placed-models.js';

const SQLITE = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' };

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

export interface PlacedApp {
  readonly app: TestApp;
  readonly orm: Orm;
  /** The base connection `td5`: one schema of the shared PGlite instance. */
  readonly base: PgliteOrmDriver;
  dispose(): Promise<void>;
}

/**
 * sqlite `default` beside `td5`, a schema of the process-wide PGlite instance, migrated. The placed models live on `td5`:
 * on `default` the sqlite suites of the same mocha process would see them. `tenancy` is laid over the suite's configuration;
 * `rest` holds the other sections a suite needs (`queue`, `workflow`); `aliases` are more names of the connection `td5`.
 */
export async function bootPlacedApp(tenancy: Record<string, unknown> = {}, rest: Record<string, unknown> = {}, aliases: Record<string, string> = {}): Promise<PlacedApp> {
  const db = await createTestDatabase({ connection: 'td5' });
  const app = await createTestApp({
    config: {
      ...rest,
      logger: SILENT,
      db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: [SQLITE, db.config], Aliases: { tenancy: 'td5', ...aliases } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, ...tenancy },
    },
    register: (c) => c.register(PgliteOrmDriver).as('orm-driver-pglite'),
  });

  const dispose = async (): Promise<void> => {
    await app.dispose();
    await db.dispose();
  };

  try {
    const orm = await db.migrate(app.container);
    return { app, orm, base: pgliteOf(orm, 'td5'), dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}

/** Rows of a statement on one driver, past the model layer. */
export function rowsOn(driver: PgliteOrmDriver, sql: string, bindings: unknown[] = []): Promise<unknown> {
  return driver.executeOnDb(sql, bindings, QueryContext.Select);
}

export function pgliteOf(orm: Orm, name: string): PgliteOrmDriver {
  const driver = orm.Connections.get(name);
  if (!(driver instanceof PgliteOrmDriver)) throw new Error(`no PGlite connection ${name}`);
  return driver;
}
