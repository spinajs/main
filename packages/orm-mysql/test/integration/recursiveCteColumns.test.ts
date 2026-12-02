/**
 * Recursive CTE queries without selected columns against a live MySQL.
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
import * as sinon from 'sinon';

import { MySqlOrmDriver } from '../../src/index.js';

const DATABASE = 'v4_ox_77b_my';
const CONNECTION = 'mysql-recursive-cte-columns';
const SERVER = {
  Host: process.env.ORM_TEST_MYSQL_HOST ?? '127.0.0.1',
  Port: Number(process.env.ORM_TEST_MYSQL_PORT ?? 13306),
  User: process.env.ORM_TEST_MYSQL_USER ?? 'root',
  Password: process.env.ORM_TEST_MYSQL_PASSWORD ?? 'root',
};
const TABLE_COLUMNS = ['Id', 'Name', 'parent_id'];

class RecursiveColumnsConf extends FrameworkConfiguration {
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

/** Its table is created after the Orm boots and never reflected, so its descriptor has no columns. */
@Connection(CONNECTION)
@Model('rc_bare')
class MyRcBare extends ModelBase<MyRcBare> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('MyRcBare', { foreignKey: 'parent_id' })
  public Children: Relation<MyRcBare, MyRcBare>;
}

const names = (category: MyRcBare): string[] => [category.Name, ...[...category.Children].flatMap(names)];
const shapes = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.keys(r).sort());

describe('mysql recursive CTE without selected columns (integration)', function () {
  this.timeout(60000);

  let admin: MySqlOrmDriver | undefined;
  let orm: Orm | undefined;

  before(async () => {
    admin = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'recursive-columns-admin', Driver: 'orm-driver-mysql', ...SERVER, Database: 'mysql' }]);
    await admin.connect();
    await admin.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
    await admin.executeOnDb(`CREATE DATABASE \`${DATABASE}\``, [], QueryContext.Schema);

    DI.clearCache();
    DI.register(RecursiveColumnsConf).as(Configuration);
    DI.register(MySqlOrmDriver).as('orm-driver-mysql');
    orm = await DI.resolve(Orm);

    await admin.executeOnDb(`CREATE TABLE \`${DATABASE}\`.rc_bare (Id INT PRIMARY KEY, parent_id INT NULL, Name VARCHAR(20) NOT NULL)`, [], QueryContext.Schema);
    await admin.executeOnDb(`INSERT INTO \`${DATABASE}\`.rc_bare VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`, [], QueryContext.Schema);
  });

  afterEach(() => {
    sinon.restore();
  });

  after(async () => {
    try {
      await orm?.dispose();
    } finally {
      await admin?.executeOnDb(`DROP DATABASE IF EXISTS \`${DATABASE}\``, [], QueryContext.Schema);
      await admin?.disconnect();
      DI.unregister(RecursiveColumnsConf);
      DI.clearCache();
    }
  });

  it('walks a tree with withRecursive() and no selected column, rows of the table columns only', async () => {
    const rows = await orm!.Connections.get(CONNECTION)!.select().from('rc_bare').withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
    expect(shapes(rows)).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });

  it('populates a @Recursive() relation of a model whose table info is empty', async () => {
    const driver = orm!.Connections.get(CONNECTION) as MySqlOrmDriver;
    const spy = sinon.spy(driver, 'executeOnDb');

    const roots = await MyRcBare.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const index = spy.args.findIndex((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));
    expect(index, 'a recursive statement was sent').to.be.greaterThan(-1);
    const rows = (await spy.returnValues.at(index)) as Array<Record<string, unknown>>;
    expect(shapes(rows)).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });
});
