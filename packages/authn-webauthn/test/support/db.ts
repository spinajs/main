import type { IContainer } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { createTestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';

import '../../src/db.js';
import { SILENT_LOGGER, webauthnOptions } from './fixtures.js';

export interface TestDb {
  readonly container: IContainer;
  readonly driver: OrmDriver;
  /** Deletes the rows a case left. */
  clear(): Promise<void>;
  dispose(): Promise<void>;
}

/** An app on the ORM stores of `/db`, over a migrated in-memory SQLite database. */
export async function bootDb(): Promise<TestDb> {
  const database = await createTestDatabase({ dialect: 'sqlite' });
  const app = await createTestApp({
    scope: 'child',
    config: { logger: SILENT_LOGGER, db: { DefaultConnection: 'default', Connections: [database.config] }, authn: { webauthn: webauthnOptions() } },
  });
  const orm = await database.migrate(app.container).catch(async (err) => {
    await app.dispose();
    throw err;
  });
  const driver = orm.Connections.get('default')!;
  return {
    container: app.container,
    driver,
    clear: async () => {
      for (const table of ['authn_webauthn_credential', 'authn_webauthn_challenge', 'authn_recovery_code']) await driver.del().from(table).where(true);
    },
    dispose: () => app.dispose(),
  };
}
