import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rc_category')
class RcCategory extends ModelBase<RcCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('RcCategory', { foreignKey: 'parent_id' })
  public Children: Relation<RcCategory, RcCategory>;
}

const names = (category: RcCategory): string[] => [category.Name, ...[...category.Children].flatMap(names)];

describe('sqlite recursive CTE on a connection with an attached database', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;

    await connection.executeOnDb(`ATTACH DATABASE ':memory:' AS s`, [], QueryContext.Schema);
    await connection.executeOnDb(`CREATE TABLE s.rc_category (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL)`, [], QueryContext.Schema);
    await connection.executeOnDb(`INSERT INTO s.rc_category VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`, [], QueryContext.Insert);
    connection.Options.Database = 's';
    await orm.reloadTableInfo({ models: [RcCategory] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('never qualifies the CTE reference with the database', () => {
    const result = connection.select().withRecursive('parent_id', 'Id').from('rc_category').columns(['Id', 'parent_id']).where('Id', 1).toDB();

    expect(result.expression).to.eq(
      'WITH RECURSIVE recursive_cte(`Id`,`parent_id`) AS ( SELECT `Id`,`parent_id` FROM `rc_category` WHERE `Id` = ? UNION ALL SELECT `$recursive$`.`Id`,`$recursive$`.`parent_id` FROM `rc_category` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
    );
  });

  it('walks a tree with withRecursive()', async () => {
    const rows = await connection.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
  });

  it('populates a @Recursive() relation', async () => {
    const roots = await RcCategory.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });
});
