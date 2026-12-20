import { DI } from '@spinajs/di';
import { AfterUpdate, Archived, BelongsTo, Connection, Model, ModelBase, ModelHook, ModelHooks, Primary, QueryContext, UpdatedAt, Version } from '@spinajs/orm';
import type { ModelRowContext, SingleRelation } from '@spinajs/orm';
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

@ModelHooks(NoteStore)
@Connection('sqlite')
@Model('held_item')
class HeldItem extends ModelBase<HeldItem> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Note: string | null;

  @AfterUpdate()
  public check(): void {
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
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE held_item (Id INTEGER PRIMARY KEY, Sku TEXT, Note TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_stamped (Id INTEGER PRIMARY KEY, Note TEXT, UpdatedAt TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_versioned (Id INTEGER PRIMARY KEY, Note TEXT, Ver INTEGER NOT NULL, ArchivedAt TEXT)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE held_owned (Id INTEGER PRIMARY KEY, Note TEXT, owner_id INTEGER)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['held_item', 'held_stamped', 'held_versioned', 'held_owned']) {
      await connection().executeOnDb(`DELETE FROM ${table}`, [], QueryContext.Delete);
    }
    await connection().executeOnDb("INSERT INTO held_item VALUES (1, 'a', 'stored')", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_stamped VALUES (1, 'stored', '2020-01-01T00:00:00.000Z')", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_versioned VALUES (1, 'stored', 1, NULL)", [], QueryContext.Insert);
    await connection().executeOnDb("INSERT INTO held_owned VALUES (1, 'stored', 1)", [], QueryContext.Insert);
    SAVED.length = 0;
    FAIL.in = undefined;
    CALLS.before = 0;
    CALLS.after = 0;
  });

  after(() => {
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

  it('sends no UPDATE for a held-only change, runs the hooks once and resolves RowsAffected 1', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    let result: unknown;
    const updates = await updatesOf('held_item', async () => (result = await item.update()));

    expect(updates).to.deep.equal([]);
    expect(CALLS).to.deep.equal({ before: 1, after: 1 });
    expect(result).to.deep.equal({ RowsAffected: 1, LastInsertId: 0 });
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

  it('save() sends no UPDATE for a held-only change and counts the row as updated', async () => {
    const item = await HeldItem.where('Id', 1).first();
    item.Note = 'kept elsewhere';

    let updated = 0;
    const updates = await updatesOf('held_item', async () => (updated = (await item.save()).Updated));

    expect(updates).to.deep.equal([]);
    expect(updated).to.eq(1);
    expect(CALLS).to.deep.equal({ before: 1, after: 1 });
    expect(item.IsDirty).to.eq(false);
  });

  for (const write of ['update', 'save'] as const) {
    it(`${write}() of a held-only change does not move @Version`, async () => {
      const item = await HeldVersioned.where('Id', 1).first();
      item.Note = 'kept elsewhere';

      // eslint-disable-next-line security/detect-object-injection
      expect(await updatesOf('held_versioned', () => item[write]())).to.deep.equal([]);
      expect(item.Ver).to.eq(1);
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
        if (write === 'update') expect(await item.update()).to.deep.equal({ RowsAffected: 1, LastInsertId: 0 });
        else expect((await item.save()).Updated).to.eq(1);
      });

      expect(updates).to.deep.equal([]);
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
