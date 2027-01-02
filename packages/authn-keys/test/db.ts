import type { Orm } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { AuthnNonce } from '@spinajs/authn-orm';
import { createTestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import { AuthnKey } from '../src/models/index.js';
import '../src/migrations/index.js';

export const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

/** An app in the root container, where the models look for their Orm, over an empty in-memory sqlite with the migrated tables. Dispose it with `afterEach(disposeTestApps)`. */
export async function bootSqlite(): Promise<Orm> {
  const db = await createTestDatabase({ dialect: 'sqlite' });
  const app = await createTestApp({ config: { logger: SILENT, db: { DefaultConnection: 'default', Connections: [db.config] } } });
  return db.migrate(app.container);
}

export async function clearKeys(): Promise<void> {
  await AuthnKey.truncate();
  await AuthnNonce.truncate();
}
