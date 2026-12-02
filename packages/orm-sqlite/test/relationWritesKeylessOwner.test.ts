import { DI } from '@spinajs/di';
// Relation is a value import: the relation decorators read the property's emitted design type.
import { Connection, HasMany, HasManyToMany, MetadataModel, MetadataRelation, Model, ModelBase, OrmException, Primary, QueryContext, Relation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('rwk_meta')
class RwkMeta extends MetadataModel<RwkMeta> {
  public owner_id: number | null;
}

@Connection('sqlite')
@Model('rwk_meta_owner')
class RwkMetaOwner extends ModelBase<RwkMetaOwner> {
  @Primary()
  public Id: number | null;

  @HasMany(RwkMeta, { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<RwkMeta, RwkMetaOwner>;
}

/** A junction keyed by the pair, so a changed link is matched by owner and target. */
@Connection('sqlite')
@Model('rwk_pair_link')
class RwkPairLink extends ModelBase<RwkPairLink> {
  @Primary()
  public order_id: number | null;

  @Primary()
  public tag_id: number;

  public Note: string;
}

@Connection('sqlite')
@Model('rwk_pair_order')
class RwkPairOrder extends ModelBase<RwkPairOrder> {
  @Primary()
  public Id: number | null;

  @HasManyToMany(RwkPairLink, UowTag, {
    targetModelPKey: 'Id',
    sourceModelPKey: 'Id',
    junctionModelTargetPk: 'tag_id',
    junctionModelSourcePk: 'order_id',
  })
  public Tags: Relation<UowTag, RwkPairOrder>;
}

@Connection('sqlite')
@Model('rwk_code_child')
class RwkCodeChild extends ModelBase<RwkCodeChild> {
  @Primary()
  public Id: number;

  public owner_code: string | null;
}

/** Joins its children on `Code`, not on its primary key. */
@Connection('sqlite')
@Model('rwk_code_owner')
class RwkCodeOwner extends ModelBase<RwkCodeOwner> {
  @Primary()
  public Id: number;

  public Code: string | null;

  @HasMany(RwkCodeChild, { foreignKey: 'owner_code', primaryKey: 'Code' })
  public Children: Relation<RwkCodeChild, RwkCodeOwner>;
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

async function rowsOf(table: string, orderBy = 'Id'): Promise<Array<Record<string, unknown>>> {
  const rows: unknown = await sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY ${orderBy}`, [], QueryContext.Select);
  return Array.isArray(rows) ? rows.filter((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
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

/** Pinned first, so that without the refusal the failure shows the call resolving and the wrong row written. */
function expectRefusedUntouched(out: { error: unknown }, untouched: boolean): void {
  expect({ resolved: out.error === undefined, untouched }).to.deep.eq({ resolved: false, untouched: true });
}

function loaded<T extends ModelBase>(model: T): T {
  model.takeSnapshot();
  return model;
}

function tag(Id: number): UowTag {
  return loaded(new UowTag({ Id, Name: `t${Id}` }));
}

const message = (write: string, relation: string, owner: string, column: string) => `${write} of relation ${relation} of ${owner} needs the owner's key value (${column})`;

describe("sqlite: a relation update() or save() of links keyed by an owner without its key is refused", function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE rwk_meta_owner (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE rwk_meta (Id INTEGER PRIMARY KEY, Key TEXT NULL, Value TEXT NULL, Type TEXT NULL, owner_id INTEGER NULL)');
    await run('CREATE TABLE rwk_pair_order (Id INTEGER PRIMARY KEY)');
    await run('CREATE TABLE rwk_pair_link (order_id INTEGER NULL, tag_id INTEGER NOT NULL, Note TEXT NULL, PRIMARY KEY (order_id, tag_id))');
    await run('CREATE TABLE rwk_code_owner (Id INTEGER PRIMARY KEY, Code TEXT NULL)');
    await run('CREATE TABLE rwk_code_child (Id INTEGER PRIMARY KEY, owner_code TEXT NULL)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    for (const table of ['uow_order_tag', 'uow_order_item', 'uow_order', 'uow_tag', 'uow_client', 'rwk_meta', 'rwk_pair_link', 'rwk_pair_order', 'rwk_code_child', 'rwk_code_owner']) {
      await run(`DELETE FROM ${table}`);
    }
    await run("INSERT INTO uow_client (Id, Name) VALUES (1, 'c')");
    await run('INSERT INTO uow_order (Id, Total, client_id) VALUES (0, 0, 1), (1, 10, 1)');
    await run("INSERT INTO uow_tag (Id, Name) VALUES (1, 't1'), (2, 't2'), (3, 't3')");
    await run("INSERT INTO uow_order_tag (Id, order_id, tag_id, Note) VALUES (1, 1, 1, 'own'), (2, NULL, 2, 'orphan'), (3, 0, 3, 'of order 0')");
    await run("INSERT INTO uow_order_item (Id, Sku, Qty, order_id) VALUES (1, 'own', 1, 1), (2, 'orphan', 1, NULL)");
    await run("INSERT INTO rwk_meta (Id, Key, Value, Type, owner_id) VALUES (1, 'k', 'orphan', 'string', NULL)");
    await run('INSERT INTO rwk_pair_order (Id) VALUES (1)');
    await run("INSERT INTO rwk_pair_link (order_id, tag_id, Note) VALUES (NULL, 2, 'orphan'), (1, 2, 'own')");
    await run("INSERT INTO rwk_code_owner (Id, Code) VALUES (5, '')");
  });

  after(() => {
    DI.clearCache();
  });

  describe('refused before any statement', () => {
    it('S1 update() of a has-many relation of a model never saved, which wrote a child with a NULL owner', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      order.Items.add(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => order.Items.update());

      expectRefusedUntouched(out, (await rowsOf('uow_order_item')).filter((r) => r.order_id === null).length === 1);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Items', 'UowOrder', 'Id'));
      expect(out.statements).to.deep.eq([]);
    });

    it('S2 update() of a many-to-many relation of a model never saved, which took the orphan link as its own', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      order.Tags.add(tag(2));

      const out = await attempt(() => order.Tags.update());

      expectRefusedUntouched(out, out.statements.length === 0);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Tags', 'UowOrder', 'Id'));
      expect(await rowsOf('uow_order_tag')).to.have.length(3);
    });

    it('S3 update() of a many-to-many relation of a model never saved, which wrote a link with a NULL owner', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      order.Tags.add(tag(3));

      const out = await attempt(() => order.Tags.update());

      expectRefusedUntouched(out, (await rowsOf('uow_order_tag')).every((r) => !(r.order_id === null && r.tag_id === 3)));
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Tags', 'UowOrder', 'Id'));
      expect(out.statements).to.deep.eq([]);
    });

    it("S4 update() of a metadata relation of a model never saved, which overwrote an orphan entry's value", async () => {
      const owner = new RwkMetaOwner();
      owner.Metadata['k'] = 'mine';

      const out = await attempt(() => owner.Metadata.update());

      expectRefusedUntouched(out, (await rowsOf('rwk_meta'))[0]?.Value === 'orphan');
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Metadata', 'RwkMetaOwner', 'Id'));
      expect(out.statements).to.deep.eq([]);
      expect(await rowsOf('rwk_meta')).to.deep.eq([{ Id: 1, Key: 'k', Value: 'orphan', Type: 'string', owner_id: null }]);
    });

    it('S5 update() of a metadata relation of a model never saved, which wrote an entry with a NULL owner', async () => {
      const owner = new RwkMetaOwner();
      owner.Metadata['n'] = 'mine';

      const out = await attempt(() => owner.Metadata.update());

      expectRefusedUntouched(out, (await rowsOf('rwk_meta')).length === 1);
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Metadata', 'RwkMetaOwner', 'Id'));
      expect(out.statements).to.deep.eq([]);
    });

    it('S6 save() of a new link of an owner whose key was set to null, which wrote a link with a NULL owner', async () => {
      const order = loaded(new UowOrder({ Id: 1, Total: 10, client_id: 1 }));
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      Reflect.set(order, 'Id', null);
      order.Tags.add(tag(3));

      const out = await attempt(() => order.save());

      expectRefusedUntouched(out, (await rowsOf('uow_order_tag')).every((r) => !(r.order_id === null && r.tag_id === 3)));
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert', 'Tags', 'UowOrder', 'order_id'));
      expect(writes(out.statements)).to.deep.eq([]);
    });

    it('save() of a changed link matched by owner and target, owner key set to null, which changed the orphan link', async () => {
      const order = loaded(new RwkPairOrder({ Id: 1 }));
      const link = loaded(new RwkPairLink({ order_id: null, tag_id: 2, Note: 'orphan' }));
      order.Tags.add(tag(2), link);
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      Reflect.set(order, 'Id', null);
      link.Note = 'changed';

      const out = await attempt(() => order.save());

      expectRefusedUntouched(out, (await rowsOf('rwk_pair_link', 'tag_id, Note')).some((r) => r.order_id === null && r.Note === 'orphan'));
      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update', 'Tags', 'RwkPairOrder', 'order_id'));
      expect(writes(out.statements)).to.deep.eq([]);
    });
  });

  describe('as before', () => {
    it('S7 save() of a changed link with its own key, owner key set to null, updates it by that key', async () => {
      const order = loaded(new UowOrder({ Id: 1, Total: 10, client_id: 1 }));
      const link = loaded(new UowOrderTag({ Id: 2, order_id: 1, tag_id: 2, Note: 'orphan' }));
      order.Tags.add(tag(2), link);
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      Reflect.set(order, 'Id', null);
      link.Note = 'changed';

      const out = await attempt(() => order.save());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([['UPDATE `uow_order_tag` SET `Note` = ? WHERE `Id` = ?', ['changed', 2]]]);
    });

    for (const key of [1, 0]) {
      it(`update() of both relations of order ${key} writes its own rows`, async () => {
        const order = loaded(new UowOrder({ Id: key, Total: 10, client_id: 1 }));
        order.Items.add(new UowOrderItem({ Sku: 'new', Qty: 1 }));
        order.Tags.add(tag(2));

        const items = await attempt(() => order.Items.update());
        const tags = await attempt(() => order.Tags.update());

        expect(items.error).to.eq(undefined);
        expect(tags.error).to.eq(undefined);
        expect(writes(items.statements)).to.deep.eq([
          ['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?) ON CONFLICT(`Id`) DO UPDATE SET `Sku` = excluded.`Sku`,`Qty` = excluded.`Qty`,`order_id` = excluded.`order_id` RETURNING *;', ['new', 1, key]],
        ]);
        expect(writes(tags.statements)).to.deep.eq([['INSERT INTO `uow_order_tag` (`order_id`,`tag_id`) VALUES (?,?)', [key, 2]]]);
      });
    }

    it('save() of a new link of order 0 writes the link with that key', async () => {
      const order = loaded(new UowOrder({ Id: 0, Total: 0, client_id: 1 }));
      order.Tags.Populated = true;
      order.snapshotRelation('Tags');
      order.Tags.add(tag(2));

      const out = await attempt(() => order.save());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([['INSERT INTO `uow_order_tag` (`order_id`,`tag_id`) VALUES (?,?)', [0, 2]]]);
    });

    it("update() of a relation whose source column holds '' writes the child with that key", async () => {
      const owner = loaded(new RwkCodeOwner({ Id: 5, Code: '' }));
      owner.Children.add(new RwkCodeChild({}));

      const out = await attempt(() => owner.Children.update());

      expect(out.error).to.eq(undefined);
      expect(await rowsOf('rwk_code_child')).to.deep.eq([{ Id: 1, owner_code: '' }]);
    });

    it('save() of a new order inserts the owner first, then its children and links', async () => {
      const order = new UowOrder({ Total: 7, client_id: 1 });
      order.Tags.add(tag(3));
      order.Items.add(new UowOrderItem({ Sku: 'new', Qty: 1 }));

      const out = await attempt(() => order.save());

      expect(out.error).to.eq(undefined);
      expect(writes(out.statements)).to.deep.eq([
        ['INSERT INTO `uow_order` (`Total`,`client_id`) VALUES (?,?)  RETURNING `Id`', [7, 1]],
        ['INSERT INTO `uow_order_item` (`Sku`,`Qty`,`order_id`) VALUES (?,?,?)  RETURNING `Id`', ['new', 1, order.Id]],
        ['INSERT INTO `uow_order_tag` (`order_id`,`tag_id`) VALUES (?,?)', [order.Id, 3]],
      ]);
    });
  });
});
