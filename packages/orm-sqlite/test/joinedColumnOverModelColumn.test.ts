import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
// Relation and SingleRelation are value imports: the decorators read them from the emitted property types.
import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';
import type { ISelectQueryBuilder, IWhereBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('jcr_owner')
class JcrOwner extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public CreatedAt: string;

  @HasMany('JcrItem', { foreignKey: 'owner_id', primaryKey: 'Id' })
  public Items: Relation<JcrItem, JcrOwner>;
}

@Connection('sqlite')
@Model('jcr_item')
class JcrItem extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public CreatedAt: string;

  public owner_id: number;

  public OwnerName: string;

  @BelongsTo(JcrOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<JcrOwner>;
}

const acme = function (this: IWhereBuilder<unknown>) {
  this.where('Name', 'acme');
};

const ITEMS = [
  [1, 'i1'],
  [2, 'i2'],
  [3, 'i3'],
  [4, 'i4'],
];

const itemRows = async () => (await rows<{ Id: number; Name: string }>('jcr_item')).map((r) => [Number(r.Id), r.Name]);

// Owners 1 acme, 2 globex; items 1 -> owner 2, 2 -> owner 1, 3 -> owner 1, 4 -> owner 2: no item shares its key or
// its Name with its owner. `OwnerName` is a column of the item table the joined owner does not have.
describe('a joined column read under a column name of the model is refused', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    const schema = sqlite.schema();
    await schema.createTable('jcr_owner', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
      t.string('CreatedAt');
    });
    await schema.createTable('jcr_item', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Name');
      t.string('CreatedAt');
      t.int('owner_id');
      t.string('OwnerName');
    });
    await db().reloadTableInfo();

    await sqlite
      .insert()
      .into('jcr_owner')
      .values([
        { Id: 1, Name: 'acme', CreatedAt: 'owner-1' },
        { Id: 2, Name: 'globex', CreatedAt: 'owner-2' },
      ]);
    await sqlite
      .insert()
      .into('jcr_item')
      .values([1, 2, 3, 4].map((Id) => ({ Id, Name: `i${Id}`, CreatedAt: `item-${Id}`, owner_id: Id === 1 || Id === 4 ? 2 : 1, OwnerName: null })));
  });

  afterEach(() => DI.clearCache());

  it("refuses the joined key under the model's key name", async () => {
    const query = JcrItem.query().innerJoin('Owner', acme, function () {
      this.select('Id');
    });

    await expect(query).to.be.rejectedWith(InvalidArgument, /join \$JcrOwner\$ selects Id, a column JcrItem has too.*select\('Id', 'JcrOwnerId'\)/);
  });

  it('refuses a joined *', async () => {
    const query = JcrItem.query().innerJoin('Owner', acme, function () {
      this.select('*');
    });

    await expect(query).to.be.rejectedWith(InvalidArgument, /join \$JcrOwner\$ selects \*, which brings Id, Name, CreatedAt/);
  });

  it("refuses the joined key beside the model's own columns", async () => {
    const query = JcrItem.query()
      .select('*')
      .innerJoin('Owner', acme, function () {
        this.select('Id');
      });

    await expect(query).to.be.rejectedWith(InvalidArgument, /selects Id, a column JcrItem has too/);
  });

  it("refuses a joined column under one of the model's other column names", async () => {
    const beside = JcrItem.query()
      .select('*')
      .innerJoin('Owner', acme, function () {
        this.select('Name');
      });
    await expect(beside).to.be.rejectedWith(InvalidArgument, /selects Name, a column JcrItem has too.*select\('Name', 'JcrOwnerName'\)/);

    const alone = JcrItem.query()
      .innerJoin('Owner', acme, function () {
        this.select('Name');
      })
      .setAlias('i');
    await expect(alone).to.be.rejectedWith(InvalidArgument, /selects Name, a column JcrItem has too/);

    const renamedOntoOwn = JcrItem.query()
      .select('*')
      .innerJoin('Owner', acme, function () {
        this.select('Name', 'OwnerName');
      });
    await expect(renamedOntoOwn).to.be.rejectedWith(InvalidArgument, /selects Name as OwnerName, a column JcrItem has too/);
  });

  it('refuses the column of a second join of the same table', async () => {
    const query = JcrItem.query()
      .select('*')
      .innerJoin({
        joinModel: JcrOwner,
        joinTableAlias: 'o1',
        sourceTablePrimaryKey: 'owner_id',
        joinTableForeignKey: 'Id',
        callback: function () {},
        queryCallback: function (this: ISelectQueryBuilder) {
          this.select('Name', 'FirstOwnerName');
        },
      } as never)
      .innerJoin({
        joinModel: JcrOwner,
        joinTableAlias: 'o2',
        sourceTablePrimaryKey: 'owner_id',
        joinTableForeignKey: 'Id',
        callback: function () {},
        queryCallback: function (this: ISelectQueryBuilder) {
          this.select('Id');
        },
      } as never);
    await expect(query).to.be.rejectedWith(InvalidArgument, /the join o2 selects Id/);
  });

  it('refuses a populate callback that selects a column the model has, and says to remove it', async () => {
    const query = JcrItem.query().populate('Owner', function () {
      this.select('Name');
    });

    await expect(query).to.be.rejectedWith(InvalidArgument, /the join \$Owner\$ selects Name, a column JcrItem has too.*The populated relation already reads Name; remove select\('Name'\) from the populate callback/);
  });

  it('refuses before a row is hydrated, so no write can reach another row', async () => {
    await expect(
      JcrItem.query()
        .select('*')
        .where('Name', 'i3')
        .innerJoin('Owner', acme, function () {
          this.select('Id');
        })
        .first(),
    ).to.be.rejectedWith(InvalidArgument);

    expect(await itemRows()).to.deep.equal(ITEMS);
  });

  it("reads a joined column under a name the model does not have, and the model's own columns", async () => {
    const [item] = await JcrItem.query()
      .select('*')
      .where('Name', 'i3')
      .innerJoin('Owner', acme, function () {
        this.select('CreatedAt', 'OwnerCreatedAt');
      })
      .asRaw<Array<Record<string, unknown>>>();
    expect(item).to.deep.equal({ Id: 3, Name: 'i3', CreatedAt: 'item-3', owner_id: 1, OwnerName: null, OwnerCreatedAt: 'owner-1' });

    const own = await JcrItem.query().select('Id').select('Name').where('Name', 'i3').innerJoin('Owner', acme);
    expect(own.map((i) => [i.Id, i.Name])).to.deep.equal([[3, 'i3']]);

    const [loaded] = await JcrItem.query().select('*').where('Name', 'i3').innerJoin('Owner', acme);
    loaded.Name = 'changed';
    await loaded.update();
    expect(await itemRows()).to.deep.equal([
      [1, 'i1'],
      [2, 'i2'],
      [3, 'changed'],
      [4, 'i4'],
    ]);
  });

  it('leaves a populate as it was', async () => {
    const items = await JcrItem.query().where('Name', 'i3').populate('Owner');
    expect(items.map((i) => [i.Id, i.Name, i.Owner.Value?.Id, i.Owner.Value?.Name])).to.deep.equal([[3, 'i3', 1, 'acme']]);
  });
});
