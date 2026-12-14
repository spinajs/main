import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { AuditWriteFailed } from '@spinajs/audit';
import { FS_ACL_CONNECTION, FS_ACL_TABLE, FsAclRecord, OrmFileAclStore } from '@spinajs/authz-fs';
import { DI } from '@spinajs/di';
import { extractMigrationDescriptor } from '@spinajs/orm';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { HistoryCoverage, historyOf } from '@spinajs/orm-history';
import { HistoryChangeReader } from '@spinajs/replay-orm';
import { useTestApp } from '@spinajs/testing';

import { AUTHZ_STATE_TRAIL } from '../../src/index.js';
import { FsAclStateCoverage_2026_11_25_02_00_01, FsAclStateTrail_2026_11_25_02_00_00 } from '../../src/fs/index.js';
import { TEST_CONFIG, driverOf } from '../support/db.js';

const TRAIL_TABLE = 'authz_state_history';
const ALICE = { type: 'user', id: 'alice' };
const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

/** The test configuration with fs_acl, its model and its migrations on `connection`. */
const aclOn = (connection: string) => ({
  ...TEST_CONFIG,
  db: { ...TEST_CONFIG.db, Aliases: { ...TEST_CONFIG.db.Aliases, [FS_ACL_CONNECTION]: connection } },
  authz: { fsAcl: { connection } },
});

const idOf = (row: unknown): string[] => (typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string' ? [row.id] : []);

async function aclIds(driver: OrmDriver): Promise<string[]> {
  const rows: unknown = await driver.select().from(FS_ACL_TABLE);
  return Array.isArray(rows) ? rows.flatMap(idOf) : [];
}

async function trailRowsOfAcl(driver: OrmDriver): Promise<number> {
  const rows: unknown = await driver.select().from(TRAIL_TABLE).where('subject_type', FS_ACL_TABLE);
  return Array.isArray(rows) ? rows.length : -1;
}

describe('@spinajs/authz-replay/fs, fs_acl beside the authz tables', function () {
  this.timeout(180_000);
  const app = useTestApp(() => ({ config: aclOn('sqlite') }));
  let orm: Orm;
  let store: OrmFileAclStore;

  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
    await DI.resolve(HistoryCoverage).record([FsAclRecord]);
    store = new OrmFileAclStore();
  });

  it('records every change of an ACL row on the authz-state trail under its id: grant, move, revoke', async () => {
    await store.grant({ fs: 'uploads', path: 'reports', subject: ALICE, relation: 'viewer' });
    const [id] = await aclIds(driverOf(orm, 'sqlite'));
    await store.moveTree('uploads', 'reports', 'uploads', 'archive');
    await store.revoke('uploads', 'archive', 'user:alice', 'viewer');
    const entries = await historyOf(FsAclRecord).of(id);
    expect(entries.map((e) => [e.entity, e.op])).to.deep.equal([
      [FS_ACL_TABLE, 'insert'],
      [FS_ACL_TABLE, 'update'],
      [FS_ACL_TABLE, 'delete'],
    ]);
    expect(entries[0].after).to.include({ id, fs: 'uploads', path: 'reports', subject_key: 'user:alice', relation: 'viewer' });
    expect(entries[1].changed).to.include.members(['path', 'path_hash']);
    expect(entries[1].after).to.include({ id, path: 'archive' });
    expect(entries[2].before).to.include({ id, path: 'archive' });
  });

  it('covers fs_acl on its connection and declares it for replay', async () => {
    const since = await new HistoryChangeReader().coveredSince(FS_ACL_TABLE);
    expect(since).to.be.instanceOf(Date);
    expect(await DI.resolve(HistoryCoverage).since(AUTHZ_STATE_TRAIL, FS_ACL_CONNECTION, FS_ACL_TABLE)).to.deep.equal(since);
  });

  it('lets db.WriteCapture.Required list fs_acl: every write of the store is observed', async () => {
    app().config.set('db.WriteCapture.Required', [FS_ACL_TABLE]);
    await store.setOwnerIfAbsent('uploads', 'a.txt', ALICE);
    await store.movePath('uploads', 'a.txt', 'uploads', 'b.txt');
    await store.deletePath('uploads', 'b.txt');
    expect((await historyOf(FsAclRecord).since(0, { limit: 100 })).map((e) => e.op)).to.deep.equal(['insert', 'update', 'delete']);
  });

  it('creates no table where the authz migrations and orm-history already did', async () => {
    const sqlite = driverOf(orm, 'sqlite');
    await new FsAclStateTrail_2026_11_25_02_00_00().up(sqlite);
    await new FsAclStateCoverage_2026_11_25_02_00_01().up(sqlite);
    expect(await sqlite.schema().tableExists(TRAIL_TABLE)).to.equal(true);
    expect(await trailRowsOfAcl(sqlite)).to.equal(0);
  });

  // The migrations spell the alias as a literal so that they do not import the optional peer.
  it('declares both migrations on the alias of FsAclRecord', () => {
    expect(extractMigrationDescriptor(FsAclStateTrail_2026_11_25_02_00_00)?.Connection).to.equal(FS_ACL_CONNECTION);
    expect(extractMigrationDescriptor(FsAclStateCoverage_2026_11_25_02_00_01)?.Connection).to.equal(FS_ACL_CONNECTION);
  });

  it('drops neither table on the authz and the default connection when rolled back', async () => {
    const sqlite = driverOf(orm, 'sqlite');
    await new FsAclStateTrail_2026_11_25_02_00_00().down(sqlite);
    await new FsAclStateCoverage_2026_11_25_02_00_01().down(sqlite);
    expect(await sqlite.schema().tableExists(TRAIL_TABLE)).to.equal(true);
    expect(await sqlite.schema().tableExists('history_coverage')).to.equal(true);
  });
});

describe('@spinajs/authz-replay/fs, fs_acl on a connection of its own', function () {
  this.timeout(180_000);
  const app = useTestApp(() => ({ config: aclOn('spare') }));
  let orm: Orm;
  let store: OrmFileAclStore;

  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
    await DI.resolve(HistoryCoverage).record([FsAclRecord]);
    store = new OrmFileAclStore();
  });

  it('puts the trail table and history_coverage beside fs_acl and records there', async () => {
    const spare = driverOf(orm, 'spare');
    expect(await spare.schema().tableExists(TRAIL_TABLE)).to.equal(true);
    expect(await spare.schema().tableExists('history_coverage')).to.equal(true);
    await store.grant({ fs: 'uploads', path: 'reports', subject: ALICE, relation: 'viewer' });
    const [id] = await aclIds(spare);
    expect((await historyOf(FsAclRecord).of(id)).map((e) => e.op)).to.deep.equal(['insert']);
    expect(await trailRowsOfAcl(spare)).to.equal(1);
    expect(await trailRowsOfAcl(driverOf(orm, 'sqlite'))).to.equal(0);
    expect(await DI.resolve(HistoryCoverage).since(AUTHZ_STATE_TRAIL, 'spare', FS_ACL_TABLE)).to.be.instanceOf(Date);
  });

  it('refuses an ACL write when the trail table is missing beside fs_acl, and keeps no row', async () => {
    const spare = driverOf(orm, 'spare');
    await new FsAclStateTrail_2026_11_25_02_00_00().down(spare);
    const refused = await failure(store.grant({ fs: 'uploads', path: 'reports', subject: ALICE, relation: 'viewer' }));
    expect(refused).to.be.instanceOf(AuditWriteFailed);
    expect(String(refused)).to.include(TRAIL_TABLE).and.include('"spare"');
    expect(await aclIds(spare)).to.deep.equal([]);
  });

  it('creates nothing where another migration already put both tables beside fs_acl', async () => {
    const spare = driverOf(orm, 'spare');
    await new FsAclStateTrail_2026_11_25_02_00_00().up(spare);
    await new FsAclStateCoverage_2026_11_25_02_00_01().up(spare);
    expect(await DI.resolve(HistoryCoverage).since(AUTHZ_STATE_TRAIL, 'spare', FS_ACL_TABLE)).to.be.instanceOf(Date);
  });
});
