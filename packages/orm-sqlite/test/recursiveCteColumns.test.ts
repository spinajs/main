import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, IWhereBuilder, Model, ModelBase, Orm, Primary, QueryContext, RawQuery, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('cn_category')
class CnCategory extends ModelBase<CnCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('CnCategory', { foreignKey: 'parent_id' })
  public Children: Relation<CnCategory, CnCategory>;
}

type Row = Record<string, unknown>;

const names = (category: { Name: string; Children: Iterable<unknown> }): string[] => [category.Name, ...[...category.Children].flatMap((c) => names(c as typeof category))];

const byId = (rows: Row[]): Row[] => [...rows].sort((a, b) => Number(a.Id) - Number(b.Id));

describe('sqlite recursive CTE column names', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE cn_category (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb("INSERT INTO cn_category VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')", [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [CnCategory] });
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  const tree = () => connection.select().from('cn_category').withRecursive('parent_id', 'Id').where('Id', 1);
  function isRoot<T>(this: IWhereBuilder<T>) {
    this.whereNull('parent_id');
  }

  it('returns a selectCondition() column on a recursive query', async () => {
    const rows = byId(await tree().columns(['Id', 'parent_id']).selectCondition('isRoot', isRoot).asRaw<Row[]>());

    expect(rows.map((r) => [r.Id, r.isRoot])).to.deep.eq([
      [1, 1],
      [2, 0],
      [3, 0],
      [4, 0],
    ]);
  });

  it('returns a selectCondition() column of a recursive model query as a boolean', async () => {
    const rows = byId((await CnCategory.query().withRecursive('parent_id', 'Id').where('Id', 1).columns(['Id', 'parent_id']).selectCondition('isRoot', isRoot)) as unknown as Row[]);

    expect(rows.map((r) => [r.Id, r.isRoot])).to.deep.eq([
      [1, true],
      [2, false],
      [3, false],
      [4, false],
    ]);
  });

  it('returns a raw select column on a recursive query, with no CTE column list', async () => {
    const query = () => tree().columns(['Id', 'parent_id']).select(new RawQuery('UPPER(Name) as up'));

    const rows = byId(await query().asRaw<Row[]>());

    expect(rows.map((r) => r.up)).to.deep.eq(['ROOT', 'A', 'B', 'A1']);
    expect(query().toDB().expression).to.not.contain('recursive_cte(');
  });

  it('returns an aliased column under its alias', async () => {
    const rows = byId(await tree().columns(['Id', 'parent_id']).select('Name', 'nm').asRaw<Row[]>());

    expect(rows.map((r) => r.nm)).to.deep.eq(['root', 'a', 'b', 'a1']);
    expect(rows.every((r) => !('Name' in r))).to.eq(true);
  });

  it('returns a column and its alias both', async () => {
    const rows = byId(await tree().columns(['Id', 'parent_id', 'Name']).select('Name', 'nm').asRaw<Row[]>());

    expect(rows.map((r) => [r.Name, r.nm])).to.deep.eq([
      ['root', 'root'],
      ['a', 'a'],
      ['b', 'b'],
      ['a1', 'a1'],
    ]);
  });

  it('rejects a raw column that reuses the name of a selected column at the server', async () => {
    const query = tree().columns(['Id', 'parent_id', 'Name']).select(new RawQuery('UPPER(Name) as up')).asRaw();

    let error: unknown;
    try {
      await query;
    } catch (err) {
      error = err;
    }

    expect(error).to.be.instanceOf(Error);
  });

  it('still writes no column list for select(*) with a selectCondition() column', async () => {
    const query = () => tree().select('*').selectCondition('isRoot', isRoot);

    const rows = byId(await query().asRaw<Row[]>());

    expect(rows.map((r) => [r.Id, r.isRoot])).to.deep.eq([
      [1, 1],
      [2, 0],
      [3, 0],
      [4, 0],
    ]);
    expect(query().toDB().expression).to.match(/^WITH RECURSIVE recursive_cte AS \(/);
  });

  it('still populates a @Recursive() relation, its rows keyed by column name', async () => {
    const spy = sinon.spy(connection, 'executeOnDb');

    const roots = await CnCategory.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const index = spy.args.findIndex((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));
    expect(index, 'a recursive statement was sent').to.be.greaterThan(-1);
    const rows = (await spy.returnValues.at(index)) as Row[];
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => ['Id', 'Name', 'parent_id']));
  });
});
