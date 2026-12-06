import { DI } from '@spinajs/di';
// Relation and SingleRelation are value imports: the decorators read them from the emitted property types.
import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

@Connection('sqlite')
@Model('mjo_owner')
class MjoOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public CreatedAt: string;

  public tenant_id: string;

  @HasMany('MjoItem', { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Items: Relation<MjoItem, MjoOwner>;
}

@Connection('sqlite')
@Model('mjo_item')
class MjoItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public CreatedAt: string;

  public tenant_id: string;

  public owner_id: number;

  @BelongsTo(MjoOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<MjoOwner>;
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

const acme = function (this: IWhereBuilder<unknown>) {
  this.where('Name', 'acme');
};

/** What a hydrated item says about itself, sorted by its key. */
const own = (items: ReadonlyArray<MjoItem>) =>
  items.map((i) => [Number(i.Id), i.Name, i.CreatedAt, i.tenant_id]).sort((a, b) => Number(a[0]) - Number(b[0]));

// Every item's own row, so a value taken from the joined owner shows.
const ITEM_2 = [2, 'i2', 'item-2', 'tenant-item'];
const ITEM_3 = [3, 'i3', 'item-3', 'tenant-item'];

// Owners 1 acme and 2 globex; items 1 -> owner 2, 2 -> owner 1, 3 -> owner 1, 4 -> owner 2. No item shares its key
// with its owner, and every colliding column (Name, CreatedAt, tenant_id) holds another value on the owner.
describe('a model query with a join and no column list selects its own columns', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    const schema = sqlite.schema();
    await schema.createTable('mjo_owner', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name').notNull();
      t.string('CreatedAt');
      t.string('tenant_id');
    });
    await schema.createTable('mjo_item', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name').notNull();
      t.string('CreatedAt');
      t.string('tenant_id');
      t.int('owner_id');
    });
    await db().reloadTableInfo();

    await sqlite
      .insert()
      .into('mjo_owner')
      .values([
        { Id: 1, Name: 'acme', CreatedAt: 'owner-1', tenant_id: 'tenant-owner' },
        { Id: 2, Name: 'globex', CreatedAt: 'owner-2', tenant_id: 'tenant-owner' },
      ]);
    await sqlite
      .insert()
      .into('mjo_item')
      .values([1, 2, 3, 4].map((Id) => ({ Id, Name: `i${Id}`, CreatedAt: `item-${Id}`, tenant_id: 'tenant-item', owner_id: Id === 1 || Id === 4 ? 2 : 1 })));
  });

  afterEach(() => DI.clearCache());

  it('with an alias set by setAlias()', async () => {
    const query = MjoItem.query().setAlias('i').innerJoin('Owner', acme);

    expect(own(await query)).to.deep.equal([ITEM_2, ITEM_3]);
    expect(sql(query)).to.eq(
      'SELECT `i`.* FROM `mjo_item` as `i` INNER JOIN `mjo_owner` as `$MjoOwner$` ON `i`.`owner_id` = `$MjoOwner$`.`Id` AND ( `$MjoOwner$`.`Name` = ? )',
    );
  });

  it('with the default alias the join gives the query', async () => {
    const query = MjoItem.query().innerJoin('Owner', acme);

    expect(own(await query)).to.deep.equal([ITEM_2, ITEM_3]);
    expect(sql(query)).to.eq(
      'SELECT `$mjo_item$`.* FROM `mjo_item` as `$mjo_item$` INNER JOIN `mjo_owner` as `$MjoOwner$` ON `$mjo_item$`.`owner_id` = `$MjoOwner$`.`Id` AND ( `$MjoOwner$`.`Name` = ? )',
    );
  });

  it('update() of a hydrated model writes its own row', async () => {
    const [item] = await MjoItem.query().where('Name', 'i3').innerJoin('Owner', acme);
    item.Name = 'changed';
    await item.update();

    const items = await rows<{ Id: number; Name: string }>('mjo_item');
    expect(items.map((r) => [Number(r.Id), r.Name])).to.deep.equal([
      [1, 'i1'],
      [2, 'i2'],
      [3, 'changed'],
      [4, 'i4'],
    ]);
    expect((await rows<{ Name: string }>('mjo_owner')).map((r) => r.Name)).to.deep.equal(['acme', 'globex']);
  });

  it('destroy() of a hydrated model deletes its own row', async () => {
    const [item] = await MjoItem.query().setAlias('i').where('Name', 'i3').innerJoin('Owner', acme);
    await item.destroy();

    expect((await rows<{ Id: number }>('mjo_item')).map((r) => Number(r.Id))).to.deep.equal([1, 2, 4]);
    expect((await rows<{ Id: number }>('mjo_owner')).map((r) => Number(r.Id))).to.deep.equal([1, 2]);
  });

  it('first()', async () => {
    const first = await MjoItem.query().where('Name', 'i3').innerJoin('Owner', acme).first();
    expect(own(first ? [first] : [])).to.deep.equal([ITEM_3]);
  });

  it('paginate()', async () => {
    const page = await MjoItem.query().innerJoin('Owner', acme).paginate({ orderBy: [['Name', 'asc']], limit: 10 });
    expect(own(page.items)).to.deep.equal([ITEM_2, ITEM_3]);
  });

  it('stream()', async () => {
    const streamed: MjoItem[] = [];
    // without a cursor SQLite streams by keyset, which needs an order
    for await (const item of MjoItem.query().innerJoin('Owner', acme).orderBy('Name').stream({ batchSize: 1 })) {
      streamed.push(item);
    }
    expect(own(streamed)).to.deep.equal([ITEM_2, ITEM_3]);
  });

  it('a join added in a populate callback', async () => {
    const owner = await MjoOwner.where('Id', 1).populate('Items', function () {
      this.innerJoin('Owner', acme);
    }).firstOrFail();

    expect(own([...owner.Items])).to.deep.equal([ITEM_2, ITEM_3]);
  });

  it('asRaw() returns the model table columns only', async () => {
    const raw = await MjoItem.query().setAlias('i').where('Name', 'i3').innerJoin('Owner', acme).asRaw<Array<Record<string, unknown>>>();

    expect(raw).to.deep.equal([{ Id: 3, Name: 'i3', CreatedAt: 'item-3', tenant_id: 'tenant-item', owner_id: 1 }]);

    const withOwner = await MjoItem.query()
      .select('*')
      .where('Name', 'i3')
      .innerJoin('Owner', acme, function () {
        this.select('Name', 'OwnerName');
      })
      .asRaw<Array<Record<string, unknown>>>();
    expect(withOwner).to.deep.equal([{ Id: 3, Name: 'i3', CreatedAt: 'item-3', tenant_id: 'tenant-item', owner_id: 1, OwnerName: 'acme' }]);
  });

  it('leaves a query with a column list, without a join, or without a model as it was', () => {
    expect(sql(MjoItem.query().select('Id').innerJoin('Owner', acme))).to.match(/^SELECT `\$mjo_item\$`\.`Id` FROM /);
    expect(sql(MjoItem.query())).to.eq('SELECT * FROM `mjo_item`');

    const driver = db().Connections.get('sqlite')!;
    const plain = driver
      .select()
      .from('mjo_item')
      .innerJoin({ joinTable: 'mjo_owner', joinTableAlias: 'o', sourceTablePrimaryKey: 'owner_id', joinTableForeignKey: 'Id', joinTableDriver: driver });
    expect(sql(plain)).to.match(/^SELECT \* FROM `mjo_item` as `\$mjo_item\$` INNER JOIN `mjo_owner` as `o`/);
  });
});
