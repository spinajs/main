import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import '@spinajs/authn-orm';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import { totpApp } from './totp-app.js';
import type { TotpAppOptions } from './totp-app.js';

const SILENT_LOGGER = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

/** A `totpApp` on the stores of authn-orm, over a migrated in-memory SQLite database of its own. */
export async function sqliteTotpApp(options: Omit<TotpAppOptions, 'store' | 'recoveryCodes' | 'config'> = {}, connection = 'default'): Promise<TestApp> {
  const database = await createTestDatabase({ dialect: 'sqlite', connection });
  const app = await totpApp({ ...options, recoveryCodes: null, config: { logger: SILENT_LOGGER, db: { DefaultConnection: connection, Connections: [database.config] } } });
  try {
    await database.migrate(app.container);
  } catch (err) {
    await app.dispose();
    throw err;
  }
  return app;
}

export interface SqliteDb {
  /** The `'default'` connection, which the authn-orm migrations and stores use. */
  readonly driver: OrmDriver;
  dispose(): Promise<void>;
}

/** One database for a whole suite, which empties it before each case with `clearMfaTables`. */
export async function bootSqlite(connection: string): Promise<SqliteDb> {
  const app = await sqliteTotpApp({}, connection);
  return { driver: (await app.resolve(Orm)).Connections.get('default')!, dispose: () => app.dispose() };
}

export async function clearMfaTables(driver: OrmDriver): Promise<void> {
  for (const table of ['authn_mfa', 'authn_recovery_code']) await driver.del().from(table).where(true);
}
