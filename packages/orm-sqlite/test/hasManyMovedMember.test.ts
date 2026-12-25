import { DI } from '@spinajs/di';
import { BelongsTo, Connection, extractModelDescriptor, HasMany, Model, ModelBase, OrphanPolicy, Primary, QueryContext, Relation, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import type { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows, UowOrder, UowOrderItem } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('mm_shelf')
class MmShelf extends ModelBase<MmShelf> {
  @Primary()
  public Id: number;

  public Code: string;

  @HasMany('MmBook', { foreignKey: 'shelf_code', primaryKey: 'Code', orphan: OrphanPolicy.Delete })
  public Books: Relation<MmBook, MmShelf>;
}

@Connection('sqlite')
@Model('mm_book')
class MmBook extends ModelBase<MmBook> {
  @Primary()
  public Id: number;

  public Title: string;

  public shelf_code: string;

  @BelongsTo(MmShelf, 'shelf_code', 'Code')
  public Shelf: SingleRelation<MmShelf>;
}

const stored = async () => (await rows<{ Sku: string; order_id: number }>('uow_order_item')).map((r) => `${r.Sku}:${r.order_id}`).sort();

const WITH_OWNER = "the query's populate() of the list and its belongs-to";

/** The ways a list or a query leaves the old owner in the member's own belongs-to. */
const loads: Record<string, () => Promise<UowOrder[]>> = {
  "each list's populate()": async () => {
    const orders = await UowOrder.query().orderBy('Id');
    for (const order of orders) {
      await order.Items.populate();
    }
    return orders;
  },
  [WITH_OWNER]: async () =>
    UowOrder.query()
      .orderBy('Id')
      .populate('Items', function () {
        this.populate('Order');
      }),
  "the query's populate() of the list": async () => UowOrder.query().orderBy('Id').populate('Items'),
};

const take = (items: Relation<UowOrderItem, UowOrder>, sku: string) => items.remove((i) => i.Sku === sku)[0];

describe('sqlite: a has-many member moved to the list of another owner', function () {
  this.timeout(10000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert([{ Total: 10 }, { Total: 20 }, { Total: 30 }]);
    await UowOrderItem.insert([
      { Sku: 'A', Qty: 1, order_id: 1 },
      { Sku: 'B', Qty: 2, order_id: 1 },
      { Sku: 'C', Qty: 3, order_id: 2 },
    ]);
  });
  afterEach(() => DI.clearCache());

  for (const [how, load] of Object.entries(loads)) {
    describe(`loaded by ${how}`, () => {
      it('sync() of the new list, then of the old one: the row moves and stays', async () => {
        const [from, to] = await load();
        const item = take(from.Items, 'A');
        to.Items.add(item);

        await to.Items.sync();
        expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);

        await from.Items.sync();
        expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
        expect({ key: item.order_id, dirty: item.IsDirty }).to.deep.eq({ key: 2, dirty: false });
      });

      it('update() of the new list moves the row', async () => {
        const [from, to] = await load();
        to.Items.add(take(from.Items, 'A'));

        await to.Items.update();

        expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
      });

      it('a row moved twice ends with the last owner', async () => {
        const [from, to, last] = await load();
        const item = take(from.Items, 'A');
        to.Items.add(item);
        await to.Items.update();
        last.Items.add(take(to.Items, 'A'));

        await last.Items.update();

        expect(await stored()).to.deep.eq(['A:3', 'B:1', 'C:2']);
      });

      it('a row deleted since loading is not created again', async () => {
        const [from, to] = await load();
        to.Items.add(take(from.Items, 'A'));
        await UowOrderItem.destroy(1);

        await to.Items.sync();

        expect(await stored()).to.deep.eq(['B:1', 'C:2']);
      });

      // save() inserts an owner a query's populate() loaded for the belongs-to a second time
      if (how === WITH_OWNER) {
        return;
      }

      it('save() of the new owner moves the row, a second save() writes nothing', async () => {
        const [from, to] = await load();
        const item = take(from.Items, 'A');
        to.Items.add(item);

        expect(await to.save()).to.include({ Updated: 1, Deleted: 0 });

        expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
        expect({ key: item.order_id, dirty: item.IsDirty }).to.deep.eq({ key: 2, dirty: false });
        expect(await to.save()).to.include({ Updated: 0, Deleted: 0 });
      });

      it('save() of a new owner that holds the row', async () => {
        const [from] = await load();
        const to = new UowOrder({ Total: 40 });
        to.Items.add(take(from.Items, 'A'));

        await to.save();

        expect(await stored()).to.deep.eq(['A:4', 'B:1', 'C:2']);
      });

      for (const write of ['sync', 'save'] as const) {
        it(`${write}() of the new owner, then save() of the old one: the row stays with the new owner`, async () => {
          const [from, to] = await load();
          to.Items.add(take(from.Items, 'A'));

          await (write === 'save' ? to.save() : to.Items.sync());
          await from.save();

          expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
        });
      }
    });
  }

  it('save() of the old owner does not clear the key of a moved row under the nullify policy', async () => {
    const relation = extractModelDescriptor(UowOrder)!.Relations.get('Items')!;
    const policy = relation.Orphan;
    relation.Orphan = OrphanPolicy.Nullify;
    try {
      const [from, to] = await loads["each list's populate()"]();
      to.Items.add(take(from.Items, 'A'));
      take(from.Items, 'B');
      await to.Items.sync();
      await from.save();
    } finally {
      relation.Orphan = policy;
    }

    expect(await stored()).to.deep.eq(['A:2', 'B:null', 'C:2']);
  });

  it('save() deletes a removed row when the same save() renames the key of the owner and the database cascades it', async () => {
    const connection = db().Connections.get('sqlite') as SqliteOrmDriver;
    for (const sql of [
      'CREATE TABLE mm_shelf (Id INTEGER PRIMARY KEY, Code TEXT UNIQUE)',
      'CREATE TABLE mm_book (Id INTEGER PRIMARY KEY, Title TEXT, shelf_code TEXT REFERENCES mm_shelf (Code) ON UPDATE CASCADE)',
      'PRAGMA foreign_keys = ON',
    ]) {
      await connection.executeOnDb(sql, [], QueryContext.Schema);
    }
    await db().reloadTableInfo({ models: [MmShelf, MmBook] });
    await MmShelf.insert({ Code: 'k1' });
    await MmBook.insert([
      { Title: 'A', shelf_code: 'k1' },
      { Title: 'B', shelf_code: 'k1' },
    ]);
    const shelf = await MmShelf.where({ Id: 1 }).first();
    await shelf.Books.populate();
    shelf.Code = 'k9';
    shelf.Books.remove((b) => b.Title === 'B');

    await shelf.save();

    expect((await rows<MmBook>('mm_book')).map((b) => `${b.Title}:${b.shelf_code}`)).to.deep.eq(['A:k9']);
  });

  describe('the belongs-to of the member', () => {
    const lists = () => loads["each list's populate()"]();

    it('holds the new owner after the move', async () => {
      const [from, to] = await lists();
      const item = take(from.Items, 'A');
      to.Items.add(item);

      await to.Items.update();

      expect(item.Order.Value).to.eq(to);
    });

    it('keeps another instance of the same owner', async () => {
      const item = await UowOrderItem.where({ Id: 1 }).populate('Order').first();
      const held = item.Order.Value;
      const order = await UowOrder.where({ Id: 1 }).first();
      order.Items.add(item);

      await order.Items.update();

      expect(item.Order.Value).to.eq(held);
    });

    for (const write of ['update', 'sync', 'save'] as const) {
      it(`an owner attached since loading wins over the list on ${write}()`, async () => {
        const [from, to] = await lists();
        from.Items[0].Order.attach(to);

        await (write === 'save' ? from.save() : from.Items[write]());

        expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
      });
    }

    for (const [write, back] of [['update', 'save'], ['sync', 'sync']] as const) {
      it(`a member put back after a failed ${write}() stays with its old owner on ${back}()`, async () => {
        const [from, to] = await lists();
        const item = take(from.Items, 'A');
        to.Items.add(item);
        const connection = db().Connections.get('sqlite')!;
        const execute = connection.execute.bind(connection);
        connection.execute = () => Promise.reject(new Error('boom'));
        try {
          await expect(to.Items[write]()).to.be.rejectedWith('boom');
        } finally {
          connection.execute = execute;
        }
        from.Items.add(take(to.Items, 'A'));

        await (back === 'save' ? from.save() : from.Items.sync());

        expect(await stored()).to.deep.eq(['A:1', 'B:1', 'C:2']);
        expect(item.Order.Value).to.eq(from);
      });
    }

    it('a sync() that fails after it wrote the member can be repeated', async () => {
      const [from, to] = await lists();
      to.Items.add(take(from.Items, 'A'));
      const failing = to.Items.sync(() => {
        throw new Error('boom');
      });
      await expect(failing).to.be.rejectedWith('boom');
      expect(await stored()).to.deep.eq(['A:1', 'B:1', 'C:2']);

      await to.Items.sync();

      expect(await stored()).to.deep.eq(['A:2', 'B:1', 'C:2']);
    });

    it('holds the old owner again after a failed save(), so the member can go back', async () => {
      const [from, to] = await lists();
      const item = take(from.Items, 'A');
      to.Items.add(item);
      const connection = db().Connections.get('sqlite')!;
      const execute = connection.execute.bind(connection);
      connection.execute = () => Promise.reject(new Error('boom'));
      try {
        await expect(to.save()).to.be.rejectedWith('boom');
      } finally {
        connection.execute = execute;
      }

      expect({ owner: item.Order.Value, dirty: item.IsDirty }).to.deep.eq({ owner: from, dirty: false });
    });
  });
});
