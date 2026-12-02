/**
 * Recursive CTE queries against a live MySQL, on a connection that sets `Database` (every MySQL connection does).
 *
 * Run by name only. Connection settings come from ORM_TEST_MYSQL_* (see README).
 */
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { Connection, HasMany, Model, ModelBase, Orm, QueryContext, Primary, Recursive, Relation } from '@spinajs/orm';
import { expect } from 'chai';
import _ from 'lodash';
import 'mocha';

import { MySqlOrmDriver } from '../../src/index.js';

const DATABASE = 'v4_ox_77a_my';
const CONNECTION = 'mysql-recursive-cte';
const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};

class RecursiveConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Migration: { Check: 'off' }, Connections: [{ Driver: 'orm-driver-mysql', Name: CONNECTION, ...SERVER, Database: DATABASE }] },
      },
      (target: unknown, source: unknown) => (Array.isArray(target) ? target.concat(source) : undefined),
    );
  }
}

@Connection(CONNECTION)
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

describe('mysql recursive CTE on a connection with a database (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;
  let orm: Orm | undefined;

  before(async () => {
    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'recursive-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.executeOnDb(`CREATE DATABASE \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.executeOnDb(`CREATE TABLE \`${DATABASE}\`.rc_category (Id INT PRIMARY KEY, parent_id INT NULL, Name VARCHAR(20) NOT NULL)`, [], QueryContext.Schema);
    await admin.executeOnDb(`INSERT INTO \`${DATABASE}\`.rc_category VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`, [], QueryContext.Schema);

    DI.clearCache();
    DI.register(RecursiveConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    orm = await DI.resolve(Orm);
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
      await admin?.disconnect();
      DI.unregister(RecursiveConf);
      DI.clearCache();
    }
  });

  it('walks a tree with withRecursive()', async () => {
    const rows = await orm!.Connections.get(CONNECTION)!.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
  });

  it('populates a @Recursive() relation', async () => {
    const roots = await RcCategory.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });
});
