import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasManyToMany, Model, ModelBase, Orm, OrmException, Primary, QueryContext, Relation, Uuid } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('mwk_tag')
class MwkTag extends ModelBase<MwkTag> {
  @Primary()
  public Id: number;

  public Code: number | null;

  @Uuid()
  public Ref: string;

  public Label: string;
}

// no primary key: a changed link is updated by its pair of keys
@Connection('sqlite')
@Model('mwk_order_tag')
class MwkOrderTag extends ModelBase<MwkOrderTag> {
  public order_id: number;

  public tag_id: number;

  public Position: number;
}

@Connection('sqlite')
@Model('mwk_order_ref')
class MwkOrderRef extends ModelBase<MwkOrderRef> {
  public order_id: number;

  @Uuid()
  public tag_ref: string;
}

const junction = { junctionModelSourcePk: 'order_id', junctionModelTargetPk: 'tag_id' };

@Connection('sqlite')
@Model('mwk_order')
class MwkOrder extends ModelBase<MwkOrder> {
  @Primary()
  public Id: number;

  public Code: number | null;

  @HasManyToMany(MwkOrderTag, MwkTag, junction)
  public Plain: Relation<MwkTag, MwkOrder>;

  @HasManyToMany(MwkOrderTag, MwkTag, { ...junction, sourceModelPKey: 'Code' })
  public BySource: Relation<MwkTag, MwkOrder>;

  @HasManyToMany(MwkOrderTag, MwkTag, { ...junction, targetModelPKey: 'Code' })
  public ByTarget: Relation<MwkTag, MwkOrder>;

  @HasManyToMany(MwkOrderTag, 'MwkTag', { ...junction, sourceModelPKey: 'Code', targetModelPKey: 'Code' })
  public ByBoth: Relation<MwkTag, MwkOrder>;

  @HasManyToMany(MwkOrderRef, MwkTag, { junctionModelSourcePk: 'order_id', junctionModelTargetPk: 'tag_ref', targetModelPKey: 'Ref' })
  public ByRef: Relation<MwkTag, MwkOrder>;
}

const REF = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

// order 1 has code 10; tags 7, 8 have codes 70, 80; `new` is inserted as tag 9 with code 90
const variants = [
  { relation: 'Plain', order: 1, newOrder: 2, red: 7, blue: 8, fresh: 9 },
  { relation: 'BySource', order: 10, newOrder: 20, red: 7, blue: 8, fresh: 9 },
  { relation: 'ByTarget', order: 1, newOrder: 2, red: 70, blue: 80, fresh: 90 },
  { relation: 'ByBoth', order: 10, newOrder: 20, red: 70, blue: 80, fresh: 90 },
] as const;

describe('sqlite many-to-many writes on the key columns the relation names', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  const run = (sql: string) => connection.executeOnDb(sql, [], QueryContext.Insert);
  const links = async () => {
    const rows = (await connection.executeOnDb('SELECT order_id, tag_id, Position FROM mwk_order_tag ORDER BY rowid', [], QueryContext.Select)) as Array<Record<string, number | null>>;
    return rows.map((r) => [r.order_id, r.tag_id, r.Position]);
  };
  const load = (relation: string) => MwkOrder.where('Id', 1).populate(relation).firstOrFail();
  const tag = (Id: number) => MwkTag.getOrFail(Id);
  const labels = async (relation: (typeof variants)[number]['relation']) => Array.from((await load(relation))[relation], (t) => t.Label).sort();

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    for (const table of [
      'mwk_order (Id INTEGER PRIMARY KEY, Code INTEGER)',
      'mwk_tag (Id INTEGER PRIMARY KEY, Code INTEGER, Ref BLOB, Label TEXT NOT NULL)',
      'mwk_order_tag (order_id INTEGER, tag_id INTEGER, Position INTEGER)',
      'mwk_order_ref (order_id INTEGER, tag_ref BLOB)',
    ]) {
      await connection.executeOnDb(`CREATE TABLE ${table}`, [], QueryContext.Schema);
    }
    await run('INSERT INTO mwk_order VALUES (1, 10)');
    await run(`INSERT INTO mwk_tag VALUES (7, 70, x'${REF.replaceAll('-', '')}', 'red'), (8, 80, NULL, 'blue')`);
    await orm.reloadTableInfo({ models: [MwkOrder, MwkTag, MwkOrderTag, MwkOrderRef] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const { relation, order: owner, newOrder, red, blue, fresh } of variants) {
    describe(relation, () => {
      const link = (...tags: number[]) => run(`INSERT INTO mwk_order_tag VALUES ${tags.map((t) => `(${owner}, ${t}, 0)`).join(', ')}`);

      it('save() inserts the links of loaded and new members once', async () => {
        const order = await load(relation);
        order[relation].add(await tag(7), { Position: 1 });
        order[relation].push(new MwkTag({ Code: 90, Label: 'new' }));

        await order.save();
        await order.save();

        const written = await links();
        expect(written).to.have.length(2);
        expect(written).to.deep.include([owner, red, 1]).and.to.deep.include([owner, fresh, null]);
        expect(await labels(relation)).to.deep.eq(['new', 'red']);
      });

      it('save() of a new owner links it by the value it was inserted with', async () => {
        const order = new MwkOrder({ Code: 20 });
        order[relation].push(await tag(7));

        await order.save();

        expect(await links()).to.deep.eq([[newOrder, red, null]]);
      });

      it('save() updates the changed junction row of a kept link only', async () => {
        await link(red, blue);
        const order = await load(relation);
        const member = order[relation].find((t) => t.Id === 8)!;
        order[relation].junction<MwkOrderTag>(member)!.Position = 5;

        await order.save();

        expect(await links()).to.deep.eq([
          [owner, red, 0],
          [owner, blue, 5],
        ]);
      });

      it('save() deletes the link of a removed member only', async () => {
        await link(red, blue);
        const order = await load(relation);
        order[relation].remove((t) => t.Id === 7);

        await order.save();

        expect(await links()).to.deep.eq([[owner, blue, 0]]);
        expect(await labels(relation)).to.deep.eq(['blue']);
      });

      it('save() deletes a link that an earlier save() wrote', async () => {
        const order = await load(relation);
        order[relation].push(await tag(7), await tag(8));
        await order.save();
        order[relation].remove((t) => t.Id === 7);

        await order.save();

        expect(await links()).to.deep.eq([[owner, blue, null]]);
      });

      it('update() adds missing links and a second one changes nothing', async () => {
        await link(blue);
        const order = await load(relation);
        order[relation].add(await tag(7), { Position: 1 });
        order[relation].push(new MwkTag({ Code: 90, Label: 'new' }));

        await order[relation].update();
        await order[relation].update();

        expect(await links()).to.deep.eq([
          [owner, blue, 0],
          [owner, red, 1],
          [owner, fresh, null],
        ]);
        expect(await labels(relation)).to.deep.eq(['blue', 'new', 'red']);
      });

      it('sync() replaces the links and a second one changes nothing', async () => {
        await link(blue);
        await run('INSERT INTO mwk_order_tag VALUES (99, 80, 0)');
        const order = await load(relation);
        order[relation].set([await tag(7)]);

        await order[relation].sync();
        await order[relation].sync();

        expect(await links()).to.deep.eq([
          [99, 80, 0],
          [owner, red, null],
        ]);
        expect(await labels(relation)).to.deep.eq(['red']);
      });

      for (const write of ['update', 'sync'] as const) {
        it(`save() after ${write}() writes no link twice and deletes the one of a member removed later`, async () => {
          await link(blue);
          const order = await load(relation);
          order[relation].push(await tag(7));
          await order[relation][write]();

          await order.save();
          expect(await links()).to.deep.eq([
            [owner, blue, 0],
            [owner, red, null],
          ]);

          order[relation].remove((t) => t.Id === 7);
          await order.save();
          expect(await links()).to.deep.eq([[owner, blue, 0]]);
        });
      }
    });
  }

  it('compares a converted key column in the model form', async () => {
    const order = await load('ByRef');
    order.ByRef.push(await tag(7));

    await order.ByRef.sync();
    await order.ByRef.sync();

    const stored = () => connection.executeOnDb('SELECT order_id, hex(tag_ref) AS ref FROM mwk_order_ref', [], QueryContext.Select);
    expect(await stored()).to.deep.eq([{ order_id: 1, ref: REF.replaceAll('-', '').toUpperCase() }]);

    const loaded = await load('ByRef');
    expect(loaded.ByRef.map((t) => t.Label)).to.deep.eq(['red']);
    loaded.ByRef.empty();
    await loaded.save();
    expect(await stored()).to.deep.eq([]);
  });

  describe('a member without a value in the key column', () => {
    const refusal = "a link of relation ByTarget of MwkOrder needs the target's key value (MwkTag.Code)";
    const withoutCode = async () => {
      const member = await tag(7);
      member.Code = null;
      return member;
    };

    beforeEach(() => run('INSERT INTO mwk_order_tag VALUES (1, 70, 0), (1, 80, 0)'));

    const LINKS = [
      [1, 70, 0],
      [1, 80, 0],
    ];

    for (const write of ['update', 'sync'] as const) {
      it(`${write}() is refused and keeps every link`, async () => {
        const order = await load('ByTarget');
        order.ByTarget.set([await withoutCode()]);

        await expect(order.ByTarget[write]()).to.be.rejectedWith(OrmException, refusal);

        expect(await links()).to.deep.eq(LINKS);
      });
    }

    it('save() is refused for a new member and inserts nothing', async () => {
      const order = await load('ByTarget');
      order.ByTarget.push(new MwkTag({ Label: 'no code' }));

      await expect(order.save()).to.be.rejectedWith(OrmException, refusal);

      expect(await links()).to.deep.eq(LINKS);
      expect(await MwkTag.where('Label', 'no code').first()).to.eq(undefined);
    });

    it('a retry after a refused save() still deletes the link of a removed member', async () => {
      const order = await load('ByTarget');
      const incomplete = new MwkTag({ Label: 'no code' });
      order.ByTarget.remove((t) => t.Id === 7);
      order.ByTarget.push(incomplete);
      await expect(order.save()).to.be.rejectedWith(OrmException, refusal);
      order.ByTarget.remove(incomplete);

      await order.save();

      expect(await links()).to.deep.eq([[1, 80, 0]]);
    });

    it('save() is refused for a removed member that was loaded without it', async () => {
      const order = await load('ByTarget');
      order.ByTarget.set([await withoutCode(), await tag(8)]);
      order.snapshotRelation('ByTarget');
      order.ByTarget.remove((t) => t.Id === 7);

      await expect(order.save()).to.be.rejectedWith(OrmException, refusal);

      expect(await links()).to.deep.eq(LINKS);
    });

    it('save() that leaves the links alone is not refused', async () => {
      const order = await load('ByTarget');
      order.ByTarget.set([await withoutCode(), await tag(8)]);
      order.Code = 11;

      await order.save();

      expect(await links()).to.deep.eq(LINKS);
    });

    it('save() is refused for an owner without its key column', async () => {
      await run('INSERT INTO mwk_order VALUES (3, NULL)');
      const order = await MwkOrder.where('Id', 3).populate('BySource').firstOrFail();
      order.BySource.push(await tag(7));

      await expect(order.save()).to.be.rejectedWith(OrmException, "insert of relation BySource of MwkOrder needs the owner's key value (order_id)");

      expect(await links()).to.deep.eq(LINKS);
    });
  });
});
