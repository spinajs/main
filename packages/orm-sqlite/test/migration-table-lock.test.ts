import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { DefaultMigrationService, IMigrationLockRequest, MigrationLockLostException, Orm, QueryContext, OrmDriver, OrmException, SessionMigrationLock, TableMigrationLock, migrationLockKey } from '@spinajs/orm';
import { expect } from 'chai';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';

const CONNECTION = 'sqlite-table-lock';
const TABLE = 'table_lock_migrations';
const LOCK_TABLE = `${TABLE}_lock`;

let dbFile = '';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class TableLockConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Filename: dbFile, Name: CONNECTION, Migration: { Table: TABLE } }] },
    };
  }
}

/** Holds its `acquire()` between reading the row of `gatedOwner` and removing it, so another writer gets in between. */
class GatedTableLock extends TableMigrationLock {
  public reached: Promise<void>;
  protected arrive!: () => void;
  protected gate: Promise<void>;
  public open!: () => void;

  constructor(
    driver: OrmDriver,
    protected gatedOwner = 'dead',
  ) {
    super(driver);
    this.reached = new Promise((resolve) => (this.arrive = resolve));
    this.gate = new Promise((resolve) => (this.open = resolve));
  }

  protected async holder(request: IMigrationLockRequest) {
    const found = await super.holder(request);

    if (found?.owner === this.gatedOwner) {
      this.arrive();
      await this.gate;
    }

    return found;
  }
}

class OneSessionLock extends SessionMigrationLock {
  public locked = false;

  protected async openSession() {
    return {
      name: 'one session',
      tryLock: async () => (this.locked = true),
      isLocked: async () => this.locked,
      unlock: async () => void (this.locked = false),
      close: async () => {},
    };
  }

  protected async isLockedByAnySession() {
    return this.locked;
  }
}

describe('sqlite TableMigrationLock', function () {
  this.timeout(15_000);

  let dir = '';
  let orm: Orm;
  let driver: OrmDriver;

  const request = (over: Partial<IMigrationLockRequest> = {}): IMigrationLockRequest => ({ key: migrationLockKey(driver, TABLE), lockTable: LOCK_TABLE, timeout: 2_000, staleAfter: 600_000, ...over });

  const row = async () => ((await driver.select().from(LOCK_TABLE).where({ Id: 1 })) as Array<{ Owner: string; AcquiredAt: Date }>)[0];

  const writeRow = async (Owner: string, ageMs = 0) => {
    await driver.del().from(LOCK_TABLE).where({ Id: 1 });
    await driver.insert().into(LOCK_TABLE).values({ Id: 1, AcquiredAt: new Date(Date.now() - ageMs), Owner });
  };

  const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as unknown }), (error: unknown) => ({ value: undefined, error }));

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-table-lock-'));
    dbFile = path.join(dir, 'table-lock.sqlite');
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const container = DI.child();
    container.register(TableLockConf).as(Configuration);
    orm = await container.resolve(Orm);
    driver = orm.Connections.get(CONNECTION)!;

    await (await driver.Container.resolve(DefaultMigrationService, [driver])).ensureStorage();
  });

  beforeEach(async () => {
    await driver.del().from(LOCK_TABLE).where({ Id: 1 });
  });

  after(async () => {
    await orm.dispose();
    DI.clearCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('two contenders for one dead holder row: exactly one of them holds the lock', async () => {
    await writeRow('dead', 60_000);

    const first = new GatedTableLock(driver);
    const firstAcquire = settle(first.acquire(request({ timeout: 1_500, staleAfter: 5_000 })));
    await first.reached;

    const second = await new TableMigrationLock(driver).acquire(request({ staleAfter: 5_000 }));
    first.open();
    const { value: firstHandle, error } = await firstAcquire;

    expect(firstHandle, 'the second steal must not remove the row the first thief just wrote').to.be.undefined;
    expect((error as Error).message).to.satisfy((m: string) => m.startsWith(`Could not acquire migration lock on connection ${CONNECTION} within 1500ms - held by ${second.holder} since `));
    expect((await row()).Owner).to.eq(second.holder);

    await second.assertHeld();
    await second.release();
  });

  describe('AcquiredAt text the converter did not write', () => {
    const pad = (n: number, width = 2) => String(n).padStart(width, '0');
    // what SpinaJS 2.x wrote: the local wall clock, no zone
    const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;

    const writeRaw = async (text: string, owner = 'dead') => {
      await driver.del().from(LOCK_TABLE).where({ Id: 1 });
      await (driver as SqliteOrmDriver).executeOnDb(`INSERT INTO ${LOCK_TABLE} (Id, AcquiredAt, Owner) VALUES (1, ?, ?)`, [text, owner], QueryContext.Insert);
    };

    const old = () => new Date(Date.now() - 3_600_000);

    for (const [label, text] of [
      ['a SpinaJS 2.x local SQL text', () => local(old())],
      ['ISO without milliseconds', () => old().toISOString().replace(/\.\d{3}Z$/, 'Z')],
      ['ISO with a +00:00 offset', () => old().toISOString().replace('Z', '+00:00')],
    ] as const) {
      it(`removes a stale row whose AcquiredAt is ${label}`, async () => {
        await writeRaw(text());

        const lock = await new TableMigrationLock(driver).acquire(request({ timeout: 1_500, staleAfter: 5_000 }));

        expect((await row()).Owner).to.eq(lock.holder);
        await lock.release();
      });
    }

    it('names the lock table and the value when AcquiredAt cannot be read', async () => {
      await writeRaw('garbage');

      const error = await settle(new TableMigrationLock(driver).acquire(request({ timeout: 300, staleAfter: 5_000 }))).then((r) => r.error);

      expect(error).to.be.instanceOf(OrmException);
      expect((error as Error).message).to.contain(LOCK_TABLE).and.contain('garbage').and.contain('by hand');
    });
  });

  it('a thief does not delete a row refreshed after it read the row as stale', async () => {
    await writeRow('dead', 60_000);

    const thief = new GatedTableLock(driver);
    const stealing = settle(thief.acquire(request({ timeout: 700, staleAfter: 5_000 })));
    await thief.reached;

    await driver.update().in(LOCK_TABLE).update({ AcquiredAt: new Date() }).where({ Id: 1, Owner: 'dead' });
    thief.open();
    const { value, error } = await stealing;

    expect(value, 'the refreshed row is live').to.be.undefined;
    expect((error as Error).message).to.contain('held by dead since ').and.not.contain('attempt(s) to remove it as stale');
    expect((await row()).Owner).to.eq('dead');
  });

  it("a holder's refresh landing between a thief's stale read and its DELETE leaves exactly one run holding", async () => {
    const staleAfter = 3_000;
    const target = driver as unknown as { executeOnDb: (statement: unknown, ...rest: unknown[]) => Promise<unknown> };
    const original = target.executeOnDb;
    let refreshed!: () => void;
    const refreshCommitted = new Promise<void>((resolve) => (refreshed = resolve));
    let held = true;

    // the first refresh is stamped on time, at staleAfter / 3, but its UPDATE reaches the database
    // only after the row already reads as stale, as behind a busy single-connection pool
    target.executeOnDb = async function (this: unknown, statement: unknown, ...rest: unknown[]) {
      if (held && typeof statement === 'string' && statement.startsWith('UPDATE') && statement.includes(LOCK_TABLE)) {
        held = false;
        await delay(2_500);
        const result = await original.call(this, statement, ...rest);
        refreshed();
        return result;
      }

      return await original.call(this, statement, ...rest);
    };

    try {
      const holder = await new TableMigrationLock(driver).acquire(request({ staleAfter, timeout: 10_000 }));
      await delay(staleAfter + 100);

      const thief = new GatedTableLock(driver, holder.holder);
      const stealing = settle(thief.acquire(request({ staleAfter, timeout: 10_000 })));
      await thief.reached;
      await refreshCommitted;
      thief.open();
      await delay(150);

      expect((await settle(holder.assertHeld())).error, 'a refresh that landed after the row went stale proves nothing').to.be.instanceOf(MigrationLockLostException);
      expect((await row()).Owner, 'the refreshed row is not deleted').to.eq(holder.holder);

      await holder.release();
      const { value: taken, error } = await stealing;

      expect(error).to.be.undefined;
      expect((await row()).Owner).to.eq(taken!.holder);
      await taken!.assertHeld();
      expect((await settle(holder.assertHeld())).error).to.be.instanceOf(MigrationLockLostException);

      await taken!.release();
    } finally {
      target.executeOnDb = original;
    }
  });

  it('a run that lost its lock does not delete the thief row on release', async () => {
    const lost = await new TableMigrationLock(driver).acquire(request());
    await writeRow('thief');

    await lost.release();

    expect((await row())?.Owner).to.eq('thief');
  });

  it('a refresh that matches no row marks the lock lost for good', async () => {
    const lost = await new TableMigrationLock(driver).acquire(request({ staleAfter: 900 }));
    await writeRow('thief');

    // the refresh runs every 300 ms; without the affected-row check it "succeeds" and the lock never reads as lost
    const deadline = Date.now() + 2_500;
    let error: unknown;

    while (!error && Date.now() < deadline) {
      error = (await settle(lost.assertHeld())).error;
      await delay(50);
    }

    expect(error).to.be.instanceOf(MigrationLockLostException);
    expect((await settle(lost.assertHeld())).error, 'lost stays lost').to.be.instanceOf(MigrationLockLostException);

    await lost.release();
    expect((await row()).Owner).to.eq('thief');
  });

  it('isHeld() reads a missing lock table as not held', async () => {
    expect(await new TableMigrationLock(driver).isHeld(request({ lockTable: 'table_lock_never_created' }))).to.be.false;
  });

  it('a session lock neither reads nor writes the lock table', async () => {
    await writeRow('live-host:4242:0badf00d');
    const lock = new OneSessionLock(driver);

    expect(await lock.isHeld(request())).to.be.false;
    const handle = await lock.acquire(request({ timeout: 300 }));
    await handle.assertHeld();
    expect(await lock.isHeld(request())).to.be.true;
    await handle.release();

    expect((await row()).Owner).to.eq('live-host:4242:0badf00d');
  });

  it('a row an earlier release wrote beside its session lock follows the StaleAfter rule', async () => {
    const marked = 'other-host:4242:0badf00d:advisory:b089dc8e';
    await writeRow(marked);

    const { error } = await settle(new TableMigrationLock(driver).acquire(request({ timeout: 100 })));
    expect((error as Error)?.message).to.contain(`held by ${marked} since `);
    expect((await row()).Owner).to.eq(marked);

    await writeRow(marked, 60_000);
    await (await new TableMigrationLock(driver).acquire(request({ staleAfter: 5_000 }))).release();
    expect(await row()).to.be.undefined;
  });
});
