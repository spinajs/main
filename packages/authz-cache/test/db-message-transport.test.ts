import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import type { AuthzChange } from '@spinajs/authz';
import { cache } from '@spinajs/cache';
import { CacheTagLog, DbMessageTransport } from '@spinajs/cache-orm';
import { DI } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MessageBusChangeBus } from '../src/index.js';
import { Node } from './support/node.js';

const SILENT_LOGGER = {
  targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
  rules: [{ name: '*', level: 'error', target: 'Empty' }],
};

const sqlite = (name: string): Record<string, unknown> => ({
  Driver: 'orm-driver-sqlite',
  Filename: ':memory:',
  Name: name,
  Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
});

/** `main` holds the tag log, `rights` the roles. */
const DB = { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('rights')] };

const change: AuthzChange = { domain: 'fs', tags: ['subject:user:alice', 'role:editor'], at: new Date() };

function connection(name: string): OrmDriver {
  const driver = DI.get(Orm)?.Connections.get(name);
  if (driver === undefined) throw new Error(`connection ${name} is not open`);
  return driver;
}

/** The transport of another process on the same database: its own cursors. */
function otherTransport(): Promise<DbMessageTransport> {
  const container = DI.child();
  container.register(CacheTagLog).asSelf();
  container.register(DbMessageTransport).asSelf();
  return container.resolve(DbMessageTransport);
}

describe('MessageBusChangeBus over DbMessageTransport', function () {
  // Every test boots an app and migrates a database; mocha's default timeout is 2 s.
  this.timeout(30_000);

  let app: TestApp;
  let here: MessageBusChangeBus;
  let heardHere: AuthzChange[];
  let elsewhere: DbMessageTransport;
  let there: Node;

  const logged = async (): Promise<string[]> => (await DI.resolve(CacheTagLog).readAfter(connection('main'), 0, 100)).map((row) => row.tag);

  /** A cached answer that rests on the decisions of alice. */
  const mayEdit = (compute: () => Promise<boolean>): Promise<boolean> => cache().wrap('alice-may-edit', { ttl: '1m', tags: ['authz:fs:subject:user:alice'] }, compute);

  beforeEach(async () => {
    // pollMs far away: the suite polls by hand.
    app = await createTestApp({ config: { logger: SILENT_LOGGER, db: DB, cache: { ttlJitter: 0, caches: { default: {} }, orm: { tagLog: { pollMs: 3_600_000 } } } } });
    await migrateTestDatabase(app.container);
    here = await app.resolve(MessageBusChangeBus);
    heardHere = [];
    here.subscribe((c) => heardHere.push(c));
    elsewhere = await otherTransport();
    there = new Node(elsewhere);
    await there.ready();
    // The local re-sync of the first connection; each case starts after it.
    await new Promise((resolve) => setImmediate(resolve));
    expect(heardHere.map((c) => [c.tags, c.local])).to.deep.eq([[['*'], true]]);
    expect(there.heard.map((c) => [c.tags, c.local])).to.deep.eq([[['*'], true]]);
    heardHere.splice(0);
    there.heard.splice(0);
  });

  afterEach(async () => {
    await there.dispose();
    await app.dispose();
  });

  it('writes the change to the tag log: another process hears it in one poll, this one once', async () => {
    expect(await (await app.resolve(MessageBus)).transport()).to.be.instanceOf(DbMessageTransport);

    await here.publish(change);
    await (await app.resolve(DbMessageTransport)).poll();

    expect(await logged()).to.have.members(['authz:fs:change:subject:user:alice', 'authz:fs:change:role:editor', 'authz:fs:*', 'authz:fs:subject:user:alice']);
    expect(await elsewhere.poll()).to.be.above(0);
    expect(there.heard.map((c) => [c.domain, c.tags])).to.deep.eq([['fs', ['subject:user:alice', 'role:editor']]]);
    expect(heardHere).to.deep.eq([change]);
  });

  // The local re-sync covers what was published before the subscription; this pins that the transport delivers what
  // commits after listen() returned, before the first poll fixed its cursor.
  it('a change committed after the other process subscribed, before its first poll, reaches it', async () => {
    const late = await otherTransport();
    const subscriber = new Node(late);
    await subscriber.ready();
    subscriber.heard.splice(0);

    try {
      await here.publish(change);
      await late.poll();

      expect(subscriber.heard.map((c) => [c.domain, c.tags])).to.deep.eq([['fs', ['subject:user:alice', 'role:editor']]]);
    } finally {
      await subscriber.dispose();
    }
  });

  it('inside a transaction on the tag-log connection the subscribers hear the change once, at once, and the commit drops what was cached in between', async () => {
    await connection('main').transaction(async () => {
      await here.publish(change);
      expect(heardHere).to.deep.eq([change]);
      expect(await mayEdit(() => Promise.resolve(true))).to.eq(true);
    });
    await (await app.resolve(DbMessageTransport)).poll();
    await elsewhere.poll();

    expect(await mayEdit(() => Promise.resolve(false))).to.eq(false);
    expect(heardHere).to.deep.eq([change]);
    expect(there.heard).to.have.length(1);
  });

  it('inside a transaction on the tag-log connection the rows roll back with it: no other process hears the change', async () => {
    try {
      await connection('main').transaction(async () => {
        await here.publish(change);
        throw new Error('rollback');
      });
    } catch {
      // the rollback the case is about
    }

    expect(await logged()).to.deep.eq([]);
    expect(await elsewhere.poll()).to.eq(0);
    expect(there.heard).to.have.length(0);
    expect(heardHere).to.have.length(1);
  });

  it('drops the cached answer when the caller of publish fails later', async () => {
    const rights = connection('rights');
    await rights.schema().createTable('grants', (table) => {
      table.string('role');
    });
    await rights.insert().into('grants').values({ role: 'editor' });
    const granted = async (): Promise<boolean> => (await rights.select<unknown[]>().from('grants')).length > 0;
    expect(await mayEdit(granted)).to.eq(true);

    const outcome = await connection('main')
      .transaction(async () => {
        await rights.transaction(async () => {
          await rights.del().from('grants').where('role', 'editor');
        });
        await here.publish(change);
        throw new Error('the caller fails later');
      })
      .catch((error: unknown) => String(error));

    expect(outcome).to.contain('the caller fails later');
    expect(await mayEdit(granted)).to.eq(false);
    expect(heardHere).to.deep.eq([change]);
  });
});
