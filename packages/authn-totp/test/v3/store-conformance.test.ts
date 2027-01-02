import 'mocha';
import { runMfaStoreConformance } from '@spinajs/authn-testing';
import { DbMfaStore } from '@spinajs/authn-orm';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { bootSqlite, clearMfaTables } from './support/sqlite.js';
import type { SqliteDb } from './support/sqlite.js';

runMfaStoreConformance('MemoryMfaSecretStore conformance', async () => new MemoryMfaSecretStore());

describe('DbMfaStore conformance (sqlite)', function () {
  this.timeout(60000);
  let db: SqliteDb;

  before(async () => {
    db = await bootSqlite('store_conf');
  });

  after(async () => {
    await db?.dispose();
  });

  runMfaStoreConformance(
    'MFA store conformance (sqlite)',
    async () => {
      await clearMfaTables(db.driver);
      return new DbMfaStore();
    },
    { timeoutMs: 30000 },
  );
});
