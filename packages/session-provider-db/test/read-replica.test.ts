import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { Orm, QueryContext } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { DI } from '@spinajs/di';
import { UserSession } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import type { DbSessionStore } from '../src/index.js';
import { DbSession } from '../src/models/DbSession.js';
import { bootStore, disposeStore, sessionConnection } from './support.js';

const HOUR = 3_600_000;
const alice = { type: 'user', id: 'alice' };

describe('db session provider with a read replica that is behind', function () {
  this.timeout(15000);

  let store: DbSessionStore;
  let primary: OrmDriver;
  let replica: SqliteOrmDriver;

  /** Copies the rows of now; the replica does not see what changes later. */
  async function replicate(): Promise<void> {
    const rows = (await primary.select().from('user_sessions')) as Record<string, unknown>[];
    for (const row of rows) {
      await replica.insert().into('user_sessions').values(row);
    }
  }

  const save = (SessionId: string, extra: Partial<ISession> = {}) => store.save(new UserSession({ SessionId, Subject: alice, State: 'active', Expiration: DateTime.now().plus({ minutes: 5 }), Data: new Map(), ...extra }));

  async function boot(db: Record<string, unknown> = {}): Promise<void> {
    store = await bootStore({ expiration: { service: 'SlidingExpiration', ttl: 60 }, db: { cleanupInterval: HOUR, ...db } }, [{ Filename: ':memory:' }]);
    primary = await sessionConnection();
    replica = (await DI.resolve(Orm)).Replicas.get('session-provider-connection')![0] as SqliteOrmDriver;

    const [table] = (await primary.select().from('sqlite_master').where('type', 'table').where('name', 'user_sessions')) as { sql: string }[];
    await replica.executeOnDb(table.sql, [], QueryContext.Schema);
  }

  beforeEach(() => boot());

  after(async () => {
    await disposeStore();
  });

  it('does not restore a session that was logged out', async () => {
    await save('ended');
    await replicate();
    await store.delete('ended');

    expect(
      (await DbSession.all()).map((r) => r.SessionId),
      'the replica still has the row',
    ).to.deep.equal(['ended']);
    expect(await store.restore('ended')).to.equal(null);
    expect(await store.listBySubject(alice)).to.deep.equal([]);
  });

  it('restores, renews and lists a session that was just issued', async () => {
    await save('new');

    const restored = await store.restore('new');
    expect(restored?.SessionId).to.equal('new');
    expect(await store.touch(restored!)).to.equal(true);
    expect((await store.listBySubject(alice)).map((s) => s.SessionId)).to.deep.equal(['new']);
  });

  it('a second save clears the columns the session no longer has', async () => {
    await save('again', { Impersonator: { type: 'user', id: 'admin' }, ExternalKey: 'idp-1', Tenant: 'acme' });
    await save('again');

    const [row] = (await primary.select().from('user_sessions')) as Record<string, unknown>[];
    expect([row.ImpersonatorId, row.ExternalKey, row.Tenant]).to.deep.equal([null, null, null]);
  });

  const REVOCATIONS: [method: string, revoke: () => Promise<number>][] = [
    ['deleteBySubject', () => store.deleteBySubject(alice)],
    ['deleteByExternalKey', () => store.deleteByExternalKey('idp-1')],
    ['deleteByTenant', () => store.deleteByTenant('acme')],
  ];
  for (const [method, revoke] of REVOCATIONS) {
    it(`${method} counts a session that was just issued`, async () => {
      await save('new', { ExternalKey: 'idp-1', Tenant: 'acme' });

      expect(await revoke()).to.equal(1);
    });
  }

  it('the sweep goes on after its first batch while the replica still shows the rows it deleted', async () => {
    await boot({ cleanupBatch: 1 });
    const passed = DateTime.now().minus({ minutes: 1 });
    await save('passed-1', { Expiration: passed });
    await save('passed-2', { Expiration: passed });
    await replicate();

    expect(await store.cleanupExpired()).to.equal(2);
  });
});
