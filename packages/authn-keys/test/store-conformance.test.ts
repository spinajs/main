import 'mocha';
import { runKeyStoreConformance } from '@spinajs/authn-testing';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';
import { disposeTestApps } from '@spinajs/testing';
import { CachedKeyStore, MemoryKeyStore, OrmKeyStore } from '../src/registry/index.js';
import { bootSqlite } from './db.js';

const CACHE = { ttlSeconds: 10, maxEntries: 10_000 };

const bus = () => new ProcessBus(new FakeTransport(new FakeWire()));

runKeyStoreConformance('MemoryKeyStore conformance', async () => new MemoryKeyStore());

runKeyStoreConformance('CachedKeyStore over MemoryKeyStore conformance', async () => new CachedKeyStore(new MemoryKeyStore(), CACHE, bus()));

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

  runKeyStoreConformance(
    'CachedKeyStore over OrmKeyStore conformance (sqlite)',
    async () => {
      await bootSqlite();
      return new CachedKeyStore(new OrmKeyStore(), CACHE, bus());
    },
    { timeoutMs: 30000 },
  );
});
