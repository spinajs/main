import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, outer, Primary, QueryContext, Relation, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

@Connection('sqlite')
@Model('sa_link')
class SaLink extends ModelBase {
  @Primary()
  public Id: number;

  public item_id: number;

  public linked_id: number;
}

@Connection('sqlite')
@Model('sa_item')
class SaItem extends ModelBase {
  @Primary()
  public Id: number;

  public a: number;

  public parent_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @BelongsTo('SaItem', 'parent_id', 'Id')
  public Parent: SingleRelation<SaItem>;

  @HasMany('SaItem', { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children: Relation<SaItem, SaItem>;

  @HasManyToMany(SaLink, 'SaItem', { junctionModelSourcePk: 'item_id', junctionModelTargetPk: 'linked_id' })
  public Links: Relation<SaItem, SaItem>;
}

// Id: a, parent, deleted
const ITEMS: Array<[number, number, number | null, boolean]> = [
  [1, 1, null, false],
  [2, 0, 1, false],
  [3, 1, 2, false],
  [4, 1, 3, true],
  [5, 0, 2, false],
  [6, 1, 1, true],
  [7, 0, 5, false],
  [8, 0, 3, false],
];

// item -> linked item
const LINKS: Array<[number, number]> = [
  [1, 2],
  [2, 3],
  [3, 1],
  [5, 3],
  [7, 6],
  [8, 7],
];

const ids = (rows: ReadonlyArray<{ Id: unknown }>) => rows.map((r) => Number(r.Id)).sort((x, y) => x - y);

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

/** The rows of a hand-written query over the same tables: what the chain reads as. */
async function right(where: string): Promise<number[]> {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) throw new Error('no sqlite connection');
  return ids((await driver.executeOnDb(`SELECT Id FROM sa_item i WHERE i.DeletedAt IS NULL AND ${where}`, [], QueryContext.Select)) as { Id: unknown }[]);
}

const a1 = function (this: IWhereBuilder<unknown>) {
  this.where('a', 1);
};
const nest = (relation: string, inner: (this: IWhereBuilder<unknown>) => void) =>
  function (this: IWhereBuilder<unknown>) {
    this.whereExist(relation, inner);
  };

const PARENT2 = 'i.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item p WHERE p.DeletedAt IS NULL AND p.Id = i.parent_id AND p.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item g WHERE g.DeletedAt IS NULL AND g.Id = p.parent_id AND g.a = 1))';
const PARENT3 =
  'i.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item p WHERE p.DeletedAt IS NULL AND p.Id = i.parent_id AND p.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item g WHERE g.DeletedAt IS NULL AND g.Id = p.parent_id AND g.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item gg WHERE gg.DeletedAt IS NULL AND gg.Id = g.parent_id AND gg.a = 1)))';
const CHILDREN2 = 'EXISTS (SELECT 1 FROM sa_item c WHERE c.DeletedAt IS NULL AND c.parent_id = i.Id AND EXISTS (SELECT 1 FROM sa_item cc WHERE cc.DeletedAt IS NULL AND cc.parent_id = c.Id AND cc.a = 1))';
const LINKS2 =
  'EXISTS (SELECT 1 FROM sa_link l WHERE l.item_id = i.Id AND EXISTS (SELECT 1 FROM sa_item t WHERE t.DeletedAt IS NULL AND t.Id = l.linked_id AND EXISTS (SELECT 1 FROM sa_link ll WHERE ll.item_id = t.Id AND EXISTS (SELECT 1 FROM sa_item tt WHERE tt.DeletedAt IS NULL AND tt.Id = ll.linked_id AND tt.a = 1))))';

const LINKS3 =
  'EXISTS (SELECT 1 FROM sa_link l WHERE l.item_id = i.Id AND EXISTS (SELECT 1 FROM sa_item t WHERE t.DeletedAt IS NULL AND t.Id = l.linked_id AND EXISTS (SELECT 1 FROM sa_link ll WHERE ll.item_id = t.Id AND EXISTS (SELECT 1 FROM sa_item tt WHERE tt.DeletedAt IS NULL AND tt.Id = ll.linked_id AND EXISTS (SELECT 1 FROM sa_link lll WHERE lll.item_id = tt.Id AND EXISTS (SELECT 1 FROM sa_item ttt WHERE ttt.DeletedAt IS NULL AND ttt.Id = lll.linked_id AND ttt.a = 1))))))';

describe('a self relation inside its own whereExist() sub-query', function () {
  this.timeout(60000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    const sqlite = db().Connections.get('sqlite')!;
    await sqlite.schema().createTable('sa_item', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('a');
      t.int('parent_id');
      t.dateTime('DeletedAt');
    });
    await sqlite.schema().createTable('sa_link', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('item_id');
      t.int('linked_id');
    });
    await db().reloadTableInfo();
    const now = DateTime.utc().toISO();
    await sqlite.insert().into('sa_item').values(ITEMS.map(([Id, a, parent_id, deleted]) => ({ Id, a, parent_id, DeletedAt: deleted ? now : null })));
    await sqlite.insert().into('sa_link').values(LINKS.map(([item_id, linked_id]) => ({ item_id, linked_id })));
  });

  afterEach(() => DI.clearCache());

  it('a to-one self relation two levels deep correlates each level with its own parent', async () => {
    const query = SaItem.query().whereExist('Parent', nest('Parent', a1));

    expect(sql(query)).to.not.match(/`sa_item_exists`\.`Id` = `sa_item_exists`\./);
    expect(ids(await query)).to.deep.equal(await right(PARENT2));
  });

  it('negated, a to-one self relation two levels deep returns no more rows than it reads as', async () => {
    const rows = ids(
      await SaItem.query().whereNot(function () {
        this.whereExist('Parent', nest('Parent', a1));
      }),
    );

    expect(rows).to.deep.equal(await right(`NOT (${PARENT2})`));
  });

  it('a to-one self relation three levels deep, plain and negated', async () => {
    expect(ids(await SaItem.query().whereExist('Parent', nest('Parent', nest('Parent', a1))))).to.deep.equal(await right(PARENT3));
    expect(
      ids(
        await SaItem.query().whereNot(function () {
          this.whereExist('Parent', nest('Parent', nest('Parent', a1)));
        }),
      ),
    ).to.deep.equal(await right(`NOT (${PARENT3})`));
  });

  it('a has-many self relation two levels deep, plain and negated', async () => {
    expect(ids(await SaItem.query().whereExist('Children', nest('Children', a1)))).to.deep.equal(await right(CHILDREN2));
    expect(ids(await SaItem.query().whereNotExists('Children', nest('Children', a1)))).to.deep.equal(await right(`NOT ${CHILDREN2}`));
  });

  it('a many-to-many self relation two levels deep through the junction, plain and negated', async () => {
    expect(ids(await SaItem.query().whereExist('Links', nest('Links', a1)))).to.deep.equal(await right(LINKS2));
    expect(ids(await SaItem.query().whereNotExists('Links', nest('Links', a1)))).to.deep.equal(await right(`NOT ${LINKS2}`));
  });

  it('a many-to-many self relation three levels deep, plain and negated', async () => {
    expect(ids(await SaItem.query().whereExist('Links', nest('Links', nest('Links', a1))))).to.deep.equal(await right(LINKS3));
    expect(ids(await SaItem.query().whereNotExists('Links', nest('Links', nest('Links', a1))))).to.deep.equal(await right(`NOT ${LINKS3}`));
  });

  it('outer(column, 2) three levels down names the first level', async () => {
    const query = SaItem.query().whereExist(
      'Parent',
      nest('Parent', function () {
        this.whereExist('Parent', function () {
          this.whereColumn('a', '=', outer('a', 2));
        });
      }),
    );
    expect(sql(query)).to.contain('`sa_item_exists3`.`a` = `sa_item_exists`.`a`');
    expect(ids(await query)).to.deep.equal(
      await right(
        'i.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item p WHERE p.DeletedAt IS NULL AND p.Id = i.parent_id AND p.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item g WHERE g.DeletedAt IS NULL AND g.Id = p.parent_id AND g.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM sa_item gg WHERE gg.DeletedAt IS NULL AND gg.Id = g.parent_id AND gg.a = p.a)))',
      ),
    );
  });

  it('a relation sub-query that does not nest in its own table keeps its alias', () => {
    expect(sql(SaItem.query().whereExist('Parent', a1))).to.equal(
      'SELECT * FROM `sa_item` WHERE `DeletedAt` IS NULL AND `parent_id` IS NOT NULL AND EXISTS ( SELECT * FROM `sa_item` as `sa_item_exists` WHERE `sa_item_exists`.`DeletedAt` IS NULL AND `sa_item_exists`.`a` = ? AND `sa_item_exists`.`Id` = `sa_item`.`parent_id` )',
    );
  });
});
