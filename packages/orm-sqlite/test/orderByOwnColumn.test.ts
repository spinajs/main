import { DI } from '@spinajs/di';
// Relation and SingleRelation are value imports: the decorators read them from the emitted property types.
import { BelongsTo, Connection, HasManyToMany, ManyToManyRelation, Model, ModelBase, NumberWrapper, Primary, RawQuery, Relation, SingleRelation, SortOrder } from '@spinajs/orm';
import type { ICompilerOutput } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('obo_owner')
class OboOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('obo_tag')
class OboTag extends ModelBase {
  @Primary()
  public Id: number;

  public Label: string;
}

@Connection('sqlite')
@Model('obo_item_tag')
class OboItemTag extends ModelBase {
  @Primary()
  public Id: number;

  public item_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('obo_item')
class OboItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public owner_id: number;

  @BelongsTo(OboOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<OboOwner>;

  @HasManyToMany(OboItemTag, OboTag, { junctionModelSourcePk: 'item_id', junctionModelTargetPk: 'tag_id' })
  public Tags: Relation<OboTag, OboItem>;
}

const orderBy = (query: { toDB(): ICompilerOutput | ICompilerOutput[] }) => String([query.toDB()].flat()[0].expression).split(' ORDER BY ')[1];

// Item 1 -> owner 3 (a), 2 -> owner 2 (b), 3 -> owner 1 (c): the owners' keys run against the items' keys.
describe("a select with a join sorts by the model's own column", function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    await sqlite.schema().createTable('obo_owner', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name').notNull();
    });
    await sqlite.schema().createTable('obo_item', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name').notNull();
      t.int('owner_id');
    });
    await sqlite.schema().createTable('obo_tag', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Label').notNull();
    });
    await sqlite.schema().createTable('obo_item_tag', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('item_id');
      t.int('tag_id');
    });
    await db().reloadTableInfo();
    await sqlite.insert().into('obo_tag').values([{ Id: 1, Label: 'y' }, { Id: 2, Label: 'x' }]);
    await sqlite.insert().into('obo_item_tag').values([{ item_id: 1, tag_id: 1 }, { item_id: 1, tag_id: 2 }]);
    await sqlite.insert().into('obo_owner').values([{ Id: 1, Name: 'c' }, { Id: 2, Name: 'b' }, { Id: 3, Name: 'a' }]);
    await sqlite.insert().into('obo_item').values([1, 2, 3].map((Id) => ({ Id, Name: `i${Id}`, owner_id: 4 - Id })));
  });

  after(() => DI.clearCache());

  const names = async (query: PromiseLike<OboItem[]>) => (await query).map((i) => i.Name);

  it('with chosen columns', async () => {
    expect(await names(OboItem.query().select('Name').leftJoin('Owner').orderByDescending('Id'))).to.deep.equal(['i3', 'i2', 'i1']);
    expect(await names(OboItem.query().select('Id').select('Name').leftJoin('Owner').orderByDescending('Id'))).to.deep.equal(['i3', 'i2', 'i1']);
  });

  it('through a wrapper', async () => {
    expect(await names(OboItem.query().leftJoin('Owner').order({ column: 'Id', order: SortOrder.DESC, wrapper: NumberWrapper }))).to.deep.equal(['i3', 'i2', 'i1']);
  });

  it('with a raw join, which sets no alias', async () => {
    const query = OboItem.query().select(new Map([['owner_id', 'OwnerKey']])).leftJoin(RawQuery.create('`obo_owner` as `o` ON `o`.`Id` = `obo_item`.`owner_id`')).orderByDescending('Id');
    expect(orderBy(query)).to.equal('`obo_item`.`Id` DESC');
    expect((await query.asRaw<{ OwnerKey: number }[]>()).map((r) => r.OwnerKey)).to.deep.equal([1, 2, 3]);
  });

  it('in a count', async () => {
    expect(await OboItem.query().leftJoin('Owner').count().orderBy('Id').asRaw()).to.deep.equal([{ count: 3 }]);
  });

  it('in a grouped query', async () => {
    const query = OboItem.query().count('*', 'n').select('owner_id').leftJoin('Owner').groupBy('owner_id').orderByDescending('owner_id');
    expect(await query.asRaw()).to.deep.equal([3, 2, 1].map((owner_id) => ({ owner_id, n: 1 })));
  });

  it('beside the sort of a relation, which keeps the alias of its own table', async () => {
    const query = OboItem.query().order('Owner.Id', SortOrder.DESC).orderBy('Id');
    expect(orderBy(query)).to.equal('`$Owner$`.`Id` DESC, `$OboItem$`.`Id` ASC');
    expect(await names(query)).to.deep.equal(['i1', 'i2', 'i3']);
  });

  it('but not when it reads another table, as the junction query of a many-to-many does', async () => {
    const [item] = await OboItem.query()
      .where('Id', 1)
      .populate('Tags', function (relation) {
        (relation as ManyToManyRelation).TableJoinQuery.order('Label');
      });
    expect(item.Tags.map((t) => t.Label)).to.deep.equal(['x', 'y']);
  });

  it('but by a select alias of the same name', async () => {
    const query = OboItem.query().select('Name').select('owner_id', 'Id').leftJoin('Owner').orderBy('Id');
    expect(orderBy(query)).to.equal('`Id` ASC');
    expect((await query.asRaw<{ Name: string }[]>()).map((r) => r.Name)).to.deep.equal(['i3', 'i2', 'i1']);
  });

  it('but by the name of a raw select, declared or not', async () => {
    const query = () => OboItem.query().select('Name').select(RawQuery.create('-`$obo_item$`.`Id` as `Id`')).leftJoin('Owner').orderBy('Id');
    for (const sorted of [query(), query().orderable('Id')]) {
      expect(orderBy(sorted)).to.equal('`Id` ASC');
      expect((await sorted.asRaw<{ Name: string }[]>()).map((r) => r.Name)).to.deep.equal(['i3', 'i2', 'i1']);
    }
  });

  it('and stays bare without a join', () => {
    expect(orderBy(OboItem.query().select('Name').orderBy('Id'))).to.equal('`Id` ASC');
  });
});
