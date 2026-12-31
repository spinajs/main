import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import type { AuthzChange } from '@spinajs/authz';
import { CacheService } from '@spinajs/cache';
import { CacheTagLog, DbTagBus } from '@spinajs/cache-orm';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { TagBusChangeBus } from '../src/index.js';
import { Node } from './support/node.js';

const SILENT_LOGGER = {
  targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
  rules: [{ name: '*', level: 'error', target: 'Empty' }],
};

const DB = {
  DefaultConnection: 'main',
  Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'main', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
};

const change: AuthzChange = { domain: 'fs', tags: ['subject:user:alice', 'role:editor'], at: new Date() };

function logDriver(): OrmDriver {
  const driver = DI.resolve(CacheTagLog).connection();
  if (driver === undefined) throw new Error('no tag-log connection');
  return driver;
}

/** The bus of another process on the same database: its own origin and cursors. */
function otherProcess(): DbTagBus {
  const container = DI.child();
  container.register(CacheTagLog).asSelf();
  container.register(DbTagBus).asSelf();
  return container.resolve(DbTagBus);
}

describe('TagBusChangeBus over DbTagBus', function () {
  // Every test boots an app and migrates a database; mocha's default timeout is 2 s.
  this.timeout(30_000);

  let app: TestApp;
  let here: TagBusChangeBus;
  let heardHere: AuthzChange[];
  let elsewhere: DbTagBus;
  let there: Node;

  beforeEach(async () => {
    // pollMs far away: the suite polls by hand.
    app = await createTestApp({ config: { logger: SILENT_LOGGER, db: DB, cache: { ttlJitter: 0, orm: { tagLog: { pollMs: 3_600_000 } } } } });
    await migrateTestDatabase(app.container);
    here = await app.resolve(TagBusChangeBus);
    heardHere = [];
    here.subscribe((c) => heardHere.push(c));
    elsewhere = otherProcess();
    there = new Node(elsewhere);
    await there.ready();
    // The local re-sync of a late first connection; each case starts after it.
    await new Promise((resolve) => setImmediate(resolve));
    expect(heardHere.map((c) => [c.tags, c.local])).to.deep.eq([[['*'], true]]);
    expect(there.heard.map((c) => [c.tags, c.local])).to.deep.eq([[['*'], true]]);
    heardHere.splice(0);
    there.heard.splice(0);
  });

  afterEach(async () => {
    await there.dispose();
    await here.dispose();
    await app.dispose();
  });

  it('rides DbTagBus: the change is appended on the tag-log connection, another engine hears it in one poll, this one once', async () => {
    expect((await app.resolve(CacheService)).bus).to.be.instanceOf(DbTagBus);

    await here.publish(change);

    const rows = await DI.resolve(CacheTagLog).readAfter(logDriver(), 0, 100);
    expect(rows.map((row) => row.tag)).to.include.members(['authz:fs:change:subject:user:alice', 'authz:fs:change:role:editor', 'authz:fs:*', 'authz:fs:subject:user:alice']);
    expect(rows.map((row) => row.origin)).to.not.include(elsewhere.origin);
    expect(await elsewhere.poll()).to.be.above(0);
    expect(there.heard.map((c) => [c.domain, c.tags])).to.deep.eq([['fs', ['subject:user:alice', 'role:editor']]]);
    expect(heardHere).to.have.length(1);
  });

  // The local re-sync covers what was published before the tag bus subscription; this pins that DbTagBus delivers what
  // commits after subscribe() returned, before the first poll fixed its cursor.
  it('a change committed after the other engine subscribed, before its first poll, reaches it', async () => {
    const late = otherProcess();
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

  it('inside a transaction on the tag-log connection the rows roll back with it: no other engine hears the change', async () => {
    try {
      await logDriver().transaction(async () => {
        await here.publish(change);
        throw new Error('rollback');
      });
    } catch {
      // the rollback the case is about
    }

    expect(await DI.resolve(CacheTagLog).readAfter(logDriver(), 0, 100)).to.deep.eq([]);
    expect(await elsewhere.poll()).to.eq(0);
    expect(there.heard).to.have.length(0);
    expect(heardHere).to.have.length(1);
  });
});
