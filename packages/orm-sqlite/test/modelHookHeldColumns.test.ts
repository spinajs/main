import { DI } from '@spinajs/di';
import { AfterUpdate, Archived, BelongsTo, Connection, Model, ModelBase, ModelHook, ModelHooks, OptimisticLockError, Primary, QueryContext, QueryMiddleware, UpdatedAt, UpdateQueryBuilder, Version } from '@spinajs/orm';
import type { ModelRowContext, QueryBuilder, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const { expect } = chai;

const SAVED: Array<{ Id: number; Note: unknown }> = [];
const CALLS = { before: 0, after: 0 };

/** What throws after the row write: the store of the held column, or a hook of the model that runs before it. */
const FAIL: { in?: 'store' | 'app hook' } = {};

function failIn(place: 'store' | 'app hook'): void {
  if (FAIL.in === place) throw new Error(`refused in ${place}`);
}

/** The row every UPDATE is narrowed to while `id` is set, as a tenancy or authorization middleware narrows it. */
const SCOPE: { id?: number; asked: number } = { asked: 0 };

class NarrowsUpdates extends QueryMiddleware {
  public afterQueryCreation(query: QueryBuilder): void {
    if (SCOPE.id === undefined || !(query instanceof UpdateQueryBuilder)) return;
    SCOPE.asked++;
    query.where('Id', SCOPE.id);
  }
}

/** The update hooks that ran and hold no column. */
const OTHERS: string[] = [];

/** Whether a hook that runs after the holder's puts `Note` back before the write. */
const UNDO = { on: false };

class WatchesUpdates extends ModelHook {
  public order = 200;

  public beforeUpdate(ctx: ModelRowContext): void {
    if (UNDO.on) Reflect.set(ctx.instance, 'Note', 'stored');
  }

  public afterUpdate(ctx: ModelRowContext): void {
    OTHERS.push(`hook of ${String(ctx.instance.PrimaryKeyValue)}`);
  }
}

/** Stores a changed `Note` elsewhere: here in `SAVED`. */
class NoteStore extends ModelHook {
  public order = 100;

  private changed = false;

  public heldColumns(): readonly string[] {
    return ['Note'];
  }

  public beforeUpdate(ctx: ModelRowContext): void {
    CALLS.before++;
    this.changed = ctx.instance.changeSet().some((c) => c.Column === 'Note');
  }

  public afterUpdate(ctx: ModelRowContext): void {
    CALLS.after++;
    if (!this.changed) return;
    failIn('store');
    SAVED.push({ Id: Number(ctx.instance.PrimaryKeyValue), Note: Reflect.get(ctx.instance, 'Note') });
  }
}

@ModelHooks(NoteStore, WatchesUpdates)
@Connection('sqlite')
@Model('held_item')
class HeldItem extends ModelBase<HeldItem> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Note: string | null;

  @AfterUpdate()
  public check(): void {
    OTHERS.push('method');
    failIn('app hook');
  }
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('held_owned')
class HeldOwned extends ModelBase<HeldOwned> {
  @Primary()
  public Id: number;

  public Note: string | null;

  public owner_id: number | null | undefined;

  @BelongsTo(HeldItem, 'owner_id')
  public Owner: SingleRelation<HeldItem>;
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('held_stamped')
class HeldStamped extends ModelBase<HeldStamped> {
  @Primary()
  public Id: number;

  public Note: string | null;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('held_versioned')
class HeldVersioned extends ModelBase<HeldVersioned> {
  @Primary()
  public Id: number;

  public Note: string | null;

  @Version()
  public Ver: number;

  @Archived()
  public ArchivedAt: DateTime;

  @AfterUpdate()
  public check(): void {
    failIn('app hook');
  }
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('scoped_plain')
class ScopedPlain extends ModelBase<ScopedPlain> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Note: string | null;

  @Archived()
  public ArchivedAt: DateTime;
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('scoped_versioned')
class ScopedVersioned extends ModelBase<ScopedVersioned> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Note: string | null;

  @Archived()
  public ArchivedAt: DateTime;

  @Version()
  public Ver: number;
}

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('scoped_stamped')
class ScopedStamped extends ModelBase<ScopedStamped> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Note: string | null;

  @Archived()
  public ArchivedAt: DateTime;

  @UpdatedAt()
  public UpdatedAt: DateTime;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

/** The UPDATE statements sent for `table` while `fn` runs. */
async function updatesOf(table: string, fn: () => Promise<unknown>): Promise<string[]> {
  const spy = sinon.spy(SqliteOrmDriver.prototype, 'executeOnDb');
  try {
    await fn();
  } finally {
    spy.restore();
  }
  return spy.args.map((a) => String(a[0])).filter((sql) => /^UPDATE\b/i.test(sql) && sql.includes(table));
}

describe('ModelHook.heldColumns()', function () {
  this.timeout(30000);

  before(async () => {
    DI.register(NarrowsUpdates).as(QueryMiddleware);
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE held_item (Id INTEGER PRIMARY KEY, Sku TEXT, Note TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_stamped (Id INTEGER PRIMARY KEY, Note TEXT, UpdatedAt TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_versioned (Id INTEGER PRIMARY KEY, Note TEXT, Ver INTEGER NOT NULL, ArchivedAt TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_owned (Id INTEGER PRIMARY KEY, Note TEXT, owner_id INTEGER)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE scoped_plain (Id INTEGER PRIMARY KEY, Sku TEXT, Note TEXT, ArchivedAt TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE scoped_versioned (Id INTEGER PRIMARY KEY, Sku TEXT, Note TEXT, ArchivedAt TEXT, Ver INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE scoped_stamped (Id INTEGER PRIMARY KEY, Sku TEXT, Note TEXT, ArchivedAt TEXT, UpdatedAt TEXT)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['held_item', 'held_stamped', 'held_versioned', 'held_owned', 'scoped_plain', 'scoped_versioned', 'scoped_stamped']) {
      await connection().executeOnDb(`DELETE FROM ${table}`, [], QueryContext.Delete);
    }
    await connection().executeOnDb("INSERT INTO held_item VALUES (1, 'a', 'stored')", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_stamped VALUES (1, 'stored', '2020-01-01T00:00:00.000Z')", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_versioned VALUES (1, 'stored', 1, NULL)", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_owned VALUES (1, 'stored', 1)", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO scoped_plain VALUES (1, 'a', 'stored', NULL)", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO scoped_versioned VALUES (1, 'a', 'stored', NULL, 1)", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO scoped_stamped VALUES (1, 'a', 'stored', NULL, '2020-01-01T00:00:00.000Z')", [], QueryContext.Insert);
    SAVED.length = 0;
    OTHERS.length = 0;
    FAIL.in = undefined;
    UNDO.on = false;
    SCOPE.id = undefined;
    SCOPE.asked = 0;
    CALLS.before = 0;
    CALLS.after = 0;
  });

  after(() => {
    SCOPE.id = undefined;
    DI.clearCache();
  });

  it('leaves a held column out of the UPDATE and writes the rest', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Sku = 'b';
    item.Note = 'kept elsewhere';

    const updates = await updatesOf('held_item', () => item.update());

    expect(updates).to.have.length(1);
    expect(updates[0]).to.contain('Sku').and.not.contain('Note');
    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'b', Note: 'stored' }]);
    expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
    expect(item.IsDirty).to.eq(false);
  });

  it('sends an UPDATE that changes nothing for a held-only change and runs the hooks once', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    let result: unknown;
    const updates = await updatesOf('held_item', async () => (result = await item.update()));

    expect(updates).to.deep.equal(['UPDATE `held_item` SET `Note` = `Note` WHERE `Id` = ?']);
    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'a', Note: 'stored' }]);
    expect(CALLS).to.deep.equal({ before: 1, after: 1 });
    expect(result).to.deep.include({ RowsAffected: 1 });
    expect(item.IsDirty).to.eq(false);
  });

  it('writes UpdatedAt alone for a held-only change of a model with @UpdatedAt', async () => {
    const item = await HeldStamped.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    const updates = await updatesOf('held_stamped', () => item.update());

    expect(updates).to.have.length(1);
    expect(updates[0]).to.contain('UpdatedAt').and.not.contain('Note');
  });

  it('leaves a held column out for a model never loaded', async () => {
    const item = new HeldItem({ Id: 1, Sku: 'c', Note: 'kept elsewhere' });

    const updates = await updatesOf('held_item', () => item.update());

    expect(updates[0]).to.contain('Sku').and.not.contain('Note');
    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'c', Note: 'stored' }]);
  });

  it('sends nothing and runs no hook when nothing changed', async () => {
    const item = await HeldItem.where('Id', 1).first();

    expect(await item.update()).to.deep.equal({ RowsAffected: 0, LastInsertId: 0 });
    expect(CALLS).to.deep.equal({ before: 0, after: 0 });
  });

  it('save() leaves a held column out of the UPDATE', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Sku = 'b';
    item.Note = 'kept elsewhere';

    await item.save();

    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'b', Note: 'stored' }]);
    expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
    expect(item.IsDirty).to.eq(false);
  });

  it('save() sends an UPDATE that changes nothing for a held-only change and counts the row as updated', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    let updated = 0;
    const updates = await updatesOf('held_item', async () => (updated = (await item.save()).Updated));

    expect(updates).to.deep.equal(['UPDATE `held_item` SET `Note` = `Note` WHERE `Id` = ?']);
    expect(updated).to.eq(1);
    expect(CALLS).to.deep.equal({ before: 1, after: 1 });
    expect(item.IsDirty).to.eq(false);
  });

  for (const write of ['update', 'save'] as const) {
    it(`${write}() of a held-only change moves @Version alone`, async () => {
      const item = await HeldVersioned.where('Id', 1).first();
      item.Note = 'kept elsewhere';

      // eslint-disable-next-line security/detect-object-injection
      expect(await updatesOf('held_versioned', () => item[write]())).to.deep.equal(['UPDATE `held_versioned` SET `Ver` = ? WHERE `Id` = ? AND `Ver` = ?']);
      expect(item.Ver).to.eq(2);
      expect(await rows('held_versioned')).to.deep.equal([{ Id: 1, Note: 'stored', Ver: 2, ArchivedAt: null }]);
    });
  }

  it('archive() writes ArchivedAt without the held column', async () => {
    const item = await HeldVersioned.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    const updates = await updatesOf('held_versioned', () => item.archive());

    expect(updates).to.have.length(1);
    expect(updates[0]).to.contain('ArchivedAt').and.not.contain('Note');
    expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
  });

  for (const write of ['update', 'save'] as const) {
    it(`${write}() counts a held change next to a relation key set to undefined, which stays dirty`, async () => {
      const item = await HeldOwned.where('Id', 1).first();
      item.Note = 'kept elsewhere';
      item.owner_id = undefined;

      const updates = await updatesOf('held_owned', async () => {
        if (write === 'update') expect(await item.update()).to.deep.include({ RowsAffected: 1 });
        else expect((await item.save()).Updated).to.eq(1);
      });

      expect(updates).to.deep.equal(['UPDATE `held_owned` SET `Note` = `Note` WHERE `Id` = ?']);
      expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
      expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['owner_id']);
    });
  }

  for (const place of ['store', 'app hook'] as const) {
    describe(`when the ${place} throws after the row write`, () => {
      for (const write of ['update', 'archive', 'save'] as const) {
        it(`a repeated ${write}() of a loaded model stores the held column`, async () => {
          const item = await HeldVersioned.where('Id', 1).first();
          item.Note = 'kept elsewhere';
          FAIL.in = place;
          // eslint-disable-next-line security/detect-object-injection
          await expect(item[write]()).to.be.rejectedWith(`refused in ${place}`);
          expect(SAVED).to.deep.equal([]);
          expect(item.IsDirty).to.eq(true);

          FAIL.in = undefined;
          // eslint-disable-next-line security/detect-object-injection
          await item[write]();

          expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
          expect(item.IsDirty).to.eq(false);
        });
      }

      for (const write of ['update', 'archive'] as const) {
        it(`a repeated ${write}() of a model never loaded stores the held column`, async () => {
          const item = new HeldVersioned({ Id: 1, Note: 'kept elsewhere', Ver: 1 });
          FAIL.in = place;
          // eslint-disable-next-line security/detect-object-injection
          await expect(item[write]()).to.be.rejectedWith(`refused in ${place}`);

          FAIL.in = undefined;
          // eslint-disable-next-line security/detect-object-injection
          await item[write]();

          expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
          expect(item.IsDirty).to.eq(false);
        });
      }

      it('the columns the row took stay clean', async () => {
        const item = await HeldItem.where('Id', 1).first();
        item.Sku = 'b';
        item.Note = 'kept elsewhere';
        FAIL.in = place;
        await expect(item.update()).to.be.rejectedWith(`refused in ${place}`);

        expect(item.changeSet()).to.deep.equal([{ Column: 'Note', OldValue: 'stored', NewValue: 'kept elsewhere' }]);
        expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'b', Note: 'stored' }]);
      });
    });
  }

  describe('when a middleware narrows the UPDATE', () => {
    /** Runs the write; a versioned model answers a row it may not write with an error. */
    async function affected(item: ScopedPlain | ScopedVersioned | ScopedStamped, write: 'update' | 'save' | 'archive'): Promise<number | string> {
      try {
        if (write === 'save') return (await item.save()).Updated;
        return (write === 'update' ? await item.update() : await item.archive()).RowsAffected;
      } catch (err) {
        return err instanceof OptimisticLockError ? 'OptimisticLockError' : String(err);
      }
    }

    for (const model of [ScopedPlain, ScopedVersioned, ScopedStamped]) {
      for (const write of ['update', 'save', 'archive'] as const) {
        for (const mixed of [false, true]) {
          const load = async (): Promise<ScopedPlain | ScopedVersioned | ScopedStamped> => {
            const item: ScopedPlain | ScopedVersioned | ScopedStamped = model === ScopedPlain ? await ScopedPlain.where('Id', 1).first() : model === ScopedVersioned ? await ScopedVersioned.where('Id', 1).first() : await ScopedStamped.where('Id', 1).first();
            item.Note = 'kept elsewhere';
            if (mixed) item.Sku = 'b';
            return item;
          };
          const change = mixed ? 'a held and a plain change' : 'a held-only change';

          it(`${write}() of ${change} of ${model.name} is stored for a row in scope`, async () => {
            const item = await load();
            SCOPE.id = 1;

            expect(await affected(item, write)).to.eq(1);

            expect(SCOPE.asked).to.eq(1);
            expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
            expect(item.IsDirty).to.eq(false);
          });

          it(`${write}() of ${change} of ${model.name} is not stored for a row out of scope, and a retry asks again`, async () => {
            const item = await load();
            const table = item.ModelDescriptor!.TableName;
            const before = await rows(table);
            SCOPE.id = 2;

            expect(await affected(item, write)).to.eq(model === ScopedVersioned ? 'OptimisticLockError' : 0);

            expect(SCOPE.asked).to.eq(1);
            expect(CALLS).to.deep.equal({ before: 1, after: 0 });
            expect(await rows(table)).to.deep.equal(before);
            expect(item.changeSet().map((c) => c.Column)).to.include('Note');

            SCOPE.id = 1;
            expect(await affected(item, write)).to.eq(1);

            expect(SAVED).to.deep.equal([{ Id: 1, Note: 'kept elsewhere' }]);
            expect(item.IsDirty).to.eq(false);
          });
        }
      }
    }

    for (const write of ['update', 'archive'] as const) {
      it(`${write}() of a model never loaded stores nothing for a row out of scope and keeps every column a change`, async () => {
        const item = new ScopedPlain({ Id: 1, Note: 'kept elsewhere' });
        SCOPE.id = 2;

        expect(await affected(item, write)).to.eq(0);

        expect(SAVED).to.deep.equal([]);
        expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Id', 'Sku', 'Note', 'ArchivedAt']);
      });
    }

    it('a relation key set to undefined and the held column both stay a change for a row out of scope', async () => {
      const item = await HeldOwned.where('Id', 1).first();
      item.Note = 'kept elsewhere';
      item.owner_id = undefined;
      SCOPE.id = 2;

      expect(await item.update()).to.deep.include({ RowsAffected: 0 });

      expect(SAVED).to.deep.equal([]);
      expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note', 'owner_id']);
    });

    for (const write of ['update', 'save'] as const) {
      for (const own of [true, false]) {
        it(`${write}() stores nothing and runs no after hook when a later hook undoes the change of a row ${own ? 'in scope' : 'out of scope'}`, async () => {
          const item = await HeldItem.where('Id', 1).first();
          item.Note = 'kept elsewhere';
          UNDO.on = true;
          SCOPE.id = own ? 1 : 2;

          // eslint-disable-next-line security/detect-object-injection
          expect(await updatesOf('held_item', () => item[write]())).to.deep.equal([]);

          expect(SAVED).to.deep.equal([]);
          expect(CALLS).to.deep.equal({ before: 1, after: 0 });
          expect(OTHERS).to.deep.equal([]);
          expect(item.IsDirty).to.eq(false);
        });
      }
    }

    it('the after hooks that hold no column do not run for a row out of scope either', async () => {
      const item = await HeldItem.where('Id', 1).first();
      item.Note = 'kept elsewhere';
      SCOPE.id = 2;

      await item.update();

      expect(OTHERS).to.deep.equal([]);
      expect(CALLS.after).to.eq(0);
    });
  });

  it('stores nothing for a key that names no row', async () => {
    const item = new HeldItem({ Id: 99, Note: 'kept elsewhere' });

    expect(await item.update()).to.deep.include({ RowsAffected: 0 });

    expect(SAVED).to.deep.equal([]);
  });

  it('refuses a held-only change of a row whose version has moved', async () => {
    const stale = await HeldVersioned.where('Id', 1).first();
    const current = await HeldVersioned.where('Id', 1).first();
    current.Note = 'first';
    await current.update();
    stale.Note = 'second';

    await expect(stale.update()).to.be.rejectedWith(OptimisticLockError);

    expect(SAVED).to.deep.equal([{ Id: 1, Note: 'first' }]);
    expect(stale.IsDirty).to.eq(true);
  });

  for (const write of ['update', 'save'] as const) {
    it(`${write}() stores nothing when the driver reports no row count`, async () => {
      const item = await HeldItem.where('Id', 1).first();
      item.Note = 'kept elsewhere';
      const stub = sinon.stub(SqliteOrmDriver.prototype, 'executeOnDb');
      stub.callThrough();
      stub.withArgs(sinon.match(/^UPDATE/)).resolves({ RowsAffected: 'unknown' });
      try {
        // eslint-disable-next-line security/detect-object-injection
        await item[write]();
      } finally {
        stub.restore();
      }

      expect(SAVED).to.deep.equal([]);
      expect(item.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);
      expect(OTHERS).to.have.members(['method', 'hook of 1']);
    });
  }

  it('a failed write of a model never loaded does not turn a column default into a change', async () => {
    const item = new HeldItem({ Id: 1, Sku: 'c' });
    FAIL.in = 'app hook';
    await expect(item.update()).to.be.rejectedWith('refused in app hook');

    FAIL.in = undefined;

    expect(await item.update()).to.deep.equal({ RowsAffected: 0, LastInsertId: 0 });
    expect(SAVED).to.deep.equal([]);
  });

  it('in a transaction that rolls back, only a held column its hook did not store stays a change', async () => {
    const failed = await HeldItem.where('Id', 1).first();
    failed.Sku = 'b';
    failed.Note = 'kept elsewhere';
    FAIL.in = 'store';
    await expect(connection().transaction(() => failed.update())).to.be.rejectedWith('refused in store');
    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'a', Note: 'stored' }]);
    expect(failed.changeSet().map((c) => c.Column)).to.deep.equal(['Note']);

    FAIL.in = undefined;
    const stored = await HeldItem.where('Id', 1).first();
    stored.Sku = 'b';
    stored.Note = 'kept elsewhere';
    const later = connection().transaction(async () => {
      await stored.update();
      throw new Error('later');
    });
    await expect(later).to.be.rejectedWith('later');
    expect(await rows('held_item')).to.deep.equal([{ Id: 1, Sku: 'a', Note: 'stored' }]);
    expect(stored.IsDirty).to.eq(false);
  });
});
