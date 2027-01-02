import 'mocha';
import { expect } from 'chai';
import { createHmac } from 'node:crypto';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { InvalidOption } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';
import type { TestDatabase } from '@spinajs/testing-orm';
import { DbThrottleStore, ThrottleRow } from '../src/db.js';

const SECRET = 's'.repeat(40);

describe('DbThrottleStore', () => {
  let database: TestDatabase;
  let app: TestApp;

  // The replica has no table, so a select that goes there fails.
  before(async () => {
    database = await createTestDatabase({ dialect: 'sqlite' });
    app = await createTestApp({ scope: 'child', config: { db: { Connections: [{ ...database.config, Replicas: [{ Filename: ':memory:' }] }] }, throttle: { secret: SECRET, resetAfterSeconds: 60 } } });
    await database.migrate(app.container);
  });

  after(async () => {
    await app.dispose();
    await database.dispose();
  });

  it('keeps a keyed hash of every id, and two instances count the same rows', async () => {
    const [a, b] = await Promise.all([app.container.child().resolve(DbThrottleStore), app.container.child().resolve(DbThrottleStore)]);
    expect(a).to.not.equal(b);
    await a.attempt('login', [{ id: 'login|account|ann@example.test', backoff: { free: 9, baseDelayMs: 1, maxDelayMs: 1 } }], ['login|account-ip|ann'], Date.now());
    await a.increment('ip:203.0.113.7', 60);
    expect(await b.increment('ip:203.0.113.7', 60)).to.include({ count: 2 });
    const hash = (id: string) => createHmac('sha256', SECRET).update(id).digest('base64url');
    expect((await ThrottleRow.query().onPrimary()).map((row) => row.k)).to.have.members(['login|account|ann@example.test', 'login|account-ip|ann', 'ip:203.0.113.7'].map(hash));
  });

  it('purges what is idle and keeps a window that still runs', async () => {
    const store = await app.container.resolve(DbThrottleStore);
    await store.purge(Date.now() + 86_400_000);
    await store.increment('short', 1);
    await store.increment('long', 3600);
    expect(await store.purge(Date.now() + 61_000)).to.equal(1);
    expect((await ThrottleRow.query().onPrimary()).map((row) => row.k)).to.deep.equal([store.rowKey('long')]);
  });
});

describe('throttle.secret', () => {
  const resolved = async (env: string, throttle: Record<string, unknown>) => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, env, config: { throttle }, register: (c) => void c.register(() => ({})).as(Orm) });
    return app.container.resolve(DbThrottleStore);
  };

  afterEach(disposeTestApps);

  it('unset: refuses to start in production, naming the key', async () => {
    for (const throttle of [{}, { secret: null }]) {
      const error = await resolved('production', throttle).catch((e: unknown) => e);
      expect(error).to.be.instanceOf(InvalidOption);
      expect(String(error)).to.contain('throttle.secret is not set').and.contain('32 characters');
    }
    await resolved('production', { secret: SECRET });
  });

  it('unset in development and test: one random secret of the process', async () => {
    const [a, b] = [await resolved('development', {}), await resolved('test', {})];
    expect(a.rowKey('id')).to.equal(b.rowKey('id'));
    expect(a.rowKey('id')).to.not.equal((await resolved('test', { secret: SECRET })).rowKey('id'));
  });
});
