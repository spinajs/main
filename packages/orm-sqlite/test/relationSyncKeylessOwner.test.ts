import { DI } from '@spinajs/di';
// Relation is a value import: the relation decorators read the property's emitted design type.
import { Connection, HasMany, MetadataModel, MetadataRelation, Model, ModelBase, OrmException, Primary, QueryContext, Relation, SoftDelete } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowOrder, UowOrderItem, UowTag } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('rsk_soft_child')
class RskSoftChild extends ModelBase<RskSoftChild> {
  @Primary()
  public Id: number;

  public owner_id: number | null;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('rsk_soft_owner')
class RskSoftOwner extends ModelBase<RskSoftOwner> {
  @Primary()
  public Id: number | null;

  @HasMany(RskSoftChild, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Children: Relation<RskSoftChild, RskSoftOwner>;
}

@Connection('sqlite')
@Model('rsk_meta')
class RskMeta extends MetadataModel<RskMeta> {
  public owner_id: number | null;
}

@Connection('sqlite')
@Model('rsk_meta_owner')
class RskMetaOwner extends ModelBase<RskMetaOwner> {
  @Primary()
  public Id: number | null;

  @HasMany(RskMeta, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<RskMeta, RskMetaOwner>;
}

@Connection('sqlite')
@Model('rsk_code_child')
class RskCodeChild extends ModelBase<RskCodeChild> {
  @Primary()
  public Id: number;

  public owner_code: string | null;
}

/** Joins its children on `Code`, not on its primary key. */
@Connection('sqlite')
@Model('rsk_code_owner')
class RskCodeOwner extends ModelBase<RskCodeOwner> {
  @Primary()
  public Id: number;

  public Code: string | null;

  @HasMany(RskCodeChild, { foreignKey: 'owner_code', primaryKey: 'Code' })
  public Children: Relation<RskCodeChild, RskCodeOwner>;
}

function sqlite(): SqliteOrmDriver {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return connection;
}

async function run(sql: string): Promise<void> {
  await sqlite().executeOnDb(sql, [], QueryContext.Schema);
}

async function rowsOf(table: string): Promise<unknown> {
  return sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY Id`, [], QueryContext.Select);
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

/** Every statement `fn` sends, and the error it rejected with. */
async function attempt(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return { error: undefined, statements: capture.statements };
  } catch (error) {
    return { error, statements: capture.statements };
  } finally {
    capture.restore();
  }
}

function loaded<T extends ModelBase>(model: T): T {
  model.takeSnapshot();
  return model;
}

function tag(Id: number): UowTag {
  return loaded(new UowTag({ Id, Name: `t${Id}` }));
}

const ORPHAN_ITEM = { Id: 2, Sku: 'orphan', Qty: 1, order_id: null };
const ORPHAN_LINK = { Id: 2, order_id: null, tag_id: 2, Note: 'orphan' };

/** Pinned first, so that without the refusal the failure shows the call resolving and the orphan row gone. */
async function expectRefusedKeeping(out: { error: unknown }, table: string, orphan: object): Promise<void> {
  const rows = await rowsOf(table);
  const orphanKept = Array.isArray(rows) && rows.some((r) => JSON.stringify(r) === JSON.stringify(orphan));
  expect({ resolved: out.error === undefined, orphanKept }).to.deep.eq({ resolved: false, orphanKept: true });
}

describe('sqlite: a relation write keyed by an owner without its key is refused', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE rsk_soft_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE rsk_soft_child (Id INTEGER PRIMARY KEY, owner_id INTEGER NULL, DeletedAt TEXT NULL)');
    await run('CREATE TABLE rsk_meta_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE rsk_meta (Id INTEGER PRIMARY KEY, Key TEXT NULL, Value TEXT NULL, Type TEXT NULL, owner_id INTEGER NULL)');
    await run('CREATE TABLE rsk_code_owner (Id INTEGER PRIMARY KEY, Code TEXT NULL)');
    await run('CREATE TABLE rsk_code_child (Id INTEGER PRIMARY KEY, owner_code TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['uow_order_tag', 'uow_order_item', 'uow_order', 'uow_tag', 'uow_client', 'rsk_soft_child', 'rsk_meta', 'rsk_code_child', 'rsk_code_owner']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (0, 0, 1), (1, 10, 1)');
    await run("INSERT INTO uow_tag (Id, Name) VALUES (1, 't1'), (2, 't2')");
    await run("INSERT INTO uow_order_tag (Id, order_id, tag_id, Note) VALUES (1, 1, 1, 'own'), (2, NULL, 2, 'orphan'), (3, 0, 1, 'of order 0')");
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'own', 1, 1), (2, 'orphan', 1, NULL), (3, 'of order 0', 1, 0)");
    await run('INSERT INTO rsk_soft_child (Id, owner_id, DeletedAt) VALUES (1, NULL, NULL)');
    await run("INSERT INTO rsk_meta (Id, Key, Value, Type, owner_id) VALUES (1, 'k', 'v', 'string', NULL)");
    await run("INSERT INTO rsk_code_owner (Id, Code) VALUES (5, 'c5')");
    await run("INSERT INTO rsk_code_child (Id, owner_code) VALUES (1, NULL), (2, 'c5'), (3, '')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before any statement, the orphan rows kept', () => {
    it('sync() of a has-many relation of a model never saved', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      expect(order.Id).to.eq(null);

      const out = await attempt(() => order.Items.sync());

      await expectRefusedKeeping(out, 'uow_order_item', ORPHAN_ITEM);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "sync of relation Items of UowOrder needs the owner's key value (Id)");
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('uow_order_item')).to.deep.include(ORPHAN_ITEM);
    });

    it('sync() of a many-to-many relation of a model never saved', async () => {
      const out = await attempt(() => new UowOrder({ Total: 7, client_id: 1 }).Tags.sync());

      await expectRefusedKeeping(out, 'uow_order_tag', ORPHAN_LINK);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "sync of relation Tags of UowOrder needs the owner's key value (Id)");
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('uow_order_tag')).to.deep.include(ORPHAN_LINK);
    });

    it('save() after a populated many-to-many member was removed from an owner whose key was set to null', async () => {
      const order = loaded(new UowOrder({ Id: 1, Total: 10, client_id: 1 }));
      const removed = tag(2);
      order.Tags.push(removed);
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      Reflect.set(order, 'Id', null);
      order.Tags.remove(removed);

      const out = await attempt(() => order.save());

      await expectRefusedKeeping(out, 'uow_order_tag', ORPHAN_LINK);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "delete of relation Tags of UowOrder needs the owner's key value (order_id)");
      expect(writes(out.statements)).to.deep.eq([]);
      expect(await rowsOf('uow_order_tag')).to.deep.include(ORPHAN_LINK);
    });

    it('sync() of a has-many relation whose target is soft-deleted, without stamping the orphans', async () => {
      const out = await attempt(() => new RskSoftOwner().Children.sync());

      await expectRefusedKeeping(out, 'rsk_soft_child', { Id: 1, owner_id: null, DeletedAt: null });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "sync of relation Children of RskSoftOwner needs the owner's key value (Id)");
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('rsk_soft_child')).to.deep.eq([{ Id: 1, owner_id: null, DeletedAt: null }]);
    });

    it('delete(key) of a metadata relation', async () => {
      const out = await attempt(() => new RskMetaOwner().Metadata.delete('k'));

      await expectRefusedKeeping(out, 'rsk_meta', { Id: 1, Key: 'k', Value: 'v', Type: 'string', owner_id: null });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "delete of relation Metadata of RskMetaOwner needs the owner's key value (Id)");
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('rsk_meta')).to.have.length(1);
    });

    it('the value checked is the relation source column, not the primary key', async () => {
      const owner = loaded(new RskCodeOwner({ Id: 5, Code: null }));

      const out = await attempt(() => owner.Children.sync());

      await expectRefusedKeeping(out, 'rsk_code_child', { Id: 1, owner_code: null });
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', "sync of relation Children of RskCodeOwner needs the owner's key value (Code)");
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('rsk_code_child')).to.have.length(3);
    });
  });

  describe('an owner with its key, as before', () => {
    for (const key of [1, 0]) {
      it(`sync() of both relations of order ${key} removes only its own rows`, async () => {
        const order = loaded(new UowOrder({ Id: key, Total: 10, client_id: 1 }));

        const items = await attempt(() => order.Items.sync());
        const tags = await attempt(() => order.Tags.sync());

        expect(items.error).to.eq(undefined);
        expect(tags.error).to.eq(undefined);
        expect(writes(items.statements)).to.deep.eq([['DELETE FROM `uow_order_item` WHERE `order_id` = ?', [key]]]);
        expect(writes(tags.statements)).to.deep.eq([['DELETE FROM `uow_order_tag` WHERE `order_id` = ?', [key]]]);
        expect(await rowsOf('uow_order_item')).to.deep.include(ORPHAN_ITEM).and.have.length(2);
        expect(await rowsOf('uow_order_tag')).to.deep.include(ORPHAN_LINK).and.have.length(2);
      });
    }

    it('save() after a populated many-to-many member was removed from order 0 deletes its own link', async () => {
      const order = loaded(new UowOrder({ Id: 0, Total: 0, client_id: 1 }));
      const removed = tag(1);
      order.Tags.push(removed);
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      order.Tags.remove(removed);

      const out = await attempt(() => order.save());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([['DELETE FROM `uow_order_tag` WHERE `order_id` = ? AND `tag_id` IN (?)', [0, 1]]]);
      expect(await rowsOf('uow_order_tag')).to.deep.include(ORPHAN_LINK).and.have.length(2);
    });

    it("a source column holding '' is a key", async () => {
      const owner = loaded(new RskCodeOwner({ Id: 5, Code: '' }));

      const out = await attempt(() => owner.Children.sync());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([['DELETE FROM `rsk_code_child` WHERE `owner_code` = ?', ['']]]);
      expect(await rowsOf('rsk_code_child')).to.deep.eq([
        { Id: 1, owner_code: null },
        { Id: 2, owner_code: 'c5' },
      ]);
    });

    it('save() of a new order inserts the owner first, then its children and links', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      order.Tags.add(tag(2));
      order.Items.add(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => order.save());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([
        ['INSERT INTO `uow_order` (`Total`,`client_id`) VALUES (?,?)  RETURNING `Id`', [7, 1]],
        ['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, order.Id]],
        ['INSERT INTO `uow_order_tag` (`order_id`,`tag_id`) VALUES (?,?)', [order.Id, 2]],
      ]);
    });
  });
});
