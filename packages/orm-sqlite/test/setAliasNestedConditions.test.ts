import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, ICompilerOutput, IWhereBuilder, Model, ModelBase, Orm, Primary, QueryContext, SingleRelation, outer } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('sa_item')
class SaNestedItem extends ModelBase<SaNestedItem> {
  @Primary()
  public Id: number;

  public Name: string;

  @BelongsTo('SaNestedItem', 'parent_id')
  public Parent: SingleRelation<SaNestedItem>;
}

type Row = Record<string, unknown>;

/** `[Id, row[column]]` per row, by Id. */
const values = (rows: Row[], column: string): Array<[number, unknown]> => rows.map((r): [number, unknown] => [Number(r.Id), r[column]]).sort((a, b) => a[0] - b[0]);

function isA<T>(this: IWhereBuilder<T>) {
  this.where('Name', 'a');
}

describe('sqlite setAlias() of a query with nested conditions', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE sa_item (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb("INSERT INTO sa_item VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b')", [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [SaNestedItem] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  const aliased = () => connection.select().from('sa_item', 'c').columns(['Id']);

  it('a selectCondition() column follows setAlias()', async () => {
    const rows = await aliased().selectCondition('isA', isA).setAlias('x').asRaw<Row[]>();

    expect(values(rows, 'isA')).to.deep.eq([
      [1, 0],
      [2, 1],
      [3, 0],
    ]);
  });

  it('a selectCondition() column of a clone follows setAlias()', async () => {
    const rows = await aliased().selectCondition('isA', isA).clone().setAlias('x').asRaw<Row[]>();

    expect(values(rows, 'isA')).to.deep.eq([
      [1, 0],
      [2, 1],
      [3, 0],
    ]);
  });

  it('a value list inside a selectCondition() follows setAlias()', async () => {
    const rows = await aliased()
      .selectCondition('isAorB', function () {
        this.whereIn('Name', ['a', 'b']);
      })
      .setAlias('x')
      .asRaw<Row[]>();

    expect(values(rows, 'isAorB')).to.deep.eq([
      [1, 0],
      [2, 1],
      [3, 1],
    ]);
  });

  it('a group nested in a selectCondition() follows setAlias()', async () => {
    const rows = await aliased()
      .selectCondition('picked', function () {
        this.where(function () {
          this.where('Name', 'a').orWhere('Id', 3);
        });
      })
      .setAlias('x')
      .asRaw<Row[]>();

    expect(values(rows, 'picked')).to.deep.eq([
      [1, 0],
      [2, 1],
      [3, 1],
    ]);
  });

  it('a where group follows setAlias()', async () => {
    const rows = await aliased()
      .where(function () {
        this.where('Name', 'a').orWhere('Id', 3);
      })
      .setAlias('x')
      .asRaw<Row[]>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([2, 3]);
  });

  it('a correlated sub-select in a selectCondition() keeps its own alias after setAlias()', async () => {
    const query = aliased()
      .selectCondition('hasChild', function () {
        this.whereExist(connection.select().from('sa_item', 'k').whereColumn('parent_id', '=', outer('Id')));
      })
      .setAlias('x');

    expect(query.toDB().expression).to.contain('FROM `sa_item` as `k` WHERE `k`.`parent_id` = `x`.`Id`');
    expect(values(await query.asRaw<Row[]>(), 'hasChild')).to.deep.eq([
      [1, 1],
      [2, 0],
      [3, 0],
    ]);
  });

  it("a belongs-to populate's merged condition keeps the relation's alias after setAlias()", async () => {
    const query = SaNestedItem.query().populate('Parent', function () {
      this.whereBetween('Id', [1, 1]);
    });
    query.toDB();

    const clone = query.clone().setAlias('k');

    expect((clone.toDB() as ICompilerOutput).expression).to.contain('`$Parent$`.`Id` BETWEEN ? AND ?');
    expect((await clone).map((i) => i.Id)).to.deep.eq([2, 3]);
  });

  it("a belongs-to populate's selectCondition() keeps the relation's alias after setAlias()", () => {
    const query = SaNestedItem.query().populate('Parent', function () {
      this.selectCondition('isFirst', function () {
        this.whereBetween('Id', [1, 1]);
      });
    });
    query.toDB();

    expect((query.clone().setAlias('k').toDB() as ICompilerOutput).expression).to.contain('CASE WHEN `$Parent$`.`Id` BETWEEN ? AND ?');
  });

  it('a group merged in by mergeBuilder() keeps its own alias after setAlias()', () => {
    const merged = connection
      .select()
      .from('sa_item', 'b')
      .where(function () {
        this.whereBetween('Id', [1, 1]);
      });
    const query = aliased();
    query.mergeBuilder(merged);

    expect(query.setAlias('x').toDB().expression).to.contain('( `b`.`Id` BETWEEN ? AND ? )');
  });

  it('a groupWhere() group follows the alias a populate gives the query', async () => {
    const items = await SaNestedItem.query().whereBetween('Id', [2, 3]).groupWhere().populate('Parent');

    expect(items.map((i) => i.Id).sort()).to.deep.eq([2, 3]);
  });

  it('a whereBetween() inside a selectCondition() follows setAlias()', async () => {
    const rows = await aliased()
      .selectCondition('inRange', function () {
        this.whereBetween('Id', [2, 3]);
      })
      .setAlias('x')
      .asRaw<Row[]>();

    expect(values(rows, 'inRange')).to.deep.eq([
      [1, 0],
      [2, 1],
      [3, 1],
    ]);
  });

  it('a whereBetween() inside a where group follows setAlias()', async () => {
    const rows = await aliased()
      .where(function () {
        this.whereBetween('Id', [2, 3]);
      })
      .setAlias('x')
      .asRaw<Row[]>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([2, 3]);
  });
});
