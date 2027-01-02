import 'mocha';
import { runKeyStoreConformance } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { OrmKeyStore } from '../src/registry/index.js';
import { bootSqlite } from './db.js';

describe('OrmKeyStore conformance', function () {
  this.timeout(60000);

  afterEach(disposeTestApps);

  runKeyStoreConformance(
    'OrmKeyStore conformance (sqlite)',
    async () => {
      await bootSqlite();
      return new OrmKeyStore();
    },
    { timeoutMs: 30000 },
  );
});
