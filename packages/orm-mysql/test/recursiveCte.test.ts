import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { SelectQueryBuilder } from '@spinajs/orm';
import '@spinajs/log';

import { MySqlOrmDriver } from '../src/index.js';

describe('mysql recursive CTE compile', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('never qualifies the CTE reference with the database', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const result = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', 1).toDB();

    expect(result.expression).to.eq(
      'WITH RECURSIVE recursive_cte(`Id`,`parent_id`) AS ( SELECT `Id`,`parent_id` FROM `categories` WHERE `Id` = ? UNION ALL SELECT `$recursive$`.`Id`,`$recursive$`.`parent_id` FROM `categories` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
    );
  });

  it('refuses paging', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').take(2);

    expect(() => query.toDB()).to.throw(NotSupported, 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of categories');
  });

  it('refuses ordering', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').orderBy('Name');

    expect(() => query.toDB()).to.throw(NotSupported, 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of categories: sort the rows in code');
  });

  it('refuses aggregates', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').count();

    expect(() => query.toDB()).to.throw(NotSupported, 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of categories: aggregate the rows in code');
  });

  it('refuses joins', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').leftJoin({ joinTable: 'tags', joinTableAlias: 't', joinTableForeignKey: 'category_id', sourceTablePrimaryKey: 'Id', joinTableDriver: driver });

    expect(() => query.toDB()).to.throw(NotSupported, 'joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of categories: load the joined rows with a query of their own');
  });

  it('refuses distinct(), which MySQL forbids in the recursive member', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).distinct();

    expect(() => query.toDB()).to.throw(NotSupported, 'distinct() is not supported on a recursive CTE query of categories on MySQL, which forbids DISTINCT in the recursive member: remove duplicate rows in code');
  });

  it('refuses distinct() before anything is sent', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);
    const sent: string[] = [];
    driver.executeOnDb = (stmt: string) => (sent.push(stmt), Promise.resolve([]));

    const err = await Promise.resolve(driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).distinct()).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).to.be.instanceOf(NotSupported);
    expect(sent).to.deep.eq([]);
  });

  it('writes no column list and selects the recursing table only when no column is selected', async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);

    const result = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').where('Id', 1).toDB();

    expect(result.expression).to.eq(
      'WITH RECURSIVE recursive_cte AS ( SELECT * FROM `categories` WHERE `Id` = ? UNION ALL SELECT `$recursive$`.* FROM `categories` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
    );
  });
});

describe('mysql recursive CTE column list', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  // Returns a factory: a builder is thenable, so an async function returning it would run it.
  const recursive = async () => {
    const driver = await DI.child().resolve(MySqlOrmDriver, [{ Name: 'mysql-recursive-compile', Driver: 'orm-driver-mysql', Database: 'shop' }]);
    return () => driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', 1);
  };

  it('names an aliased column by its alias', async () => {
    const result = (await recursive())().select('Name', 'nm').toDB();

    expect(result.expression).to.eq(
      'WITH RECURSIVE recursive_cte(`Id`,`parent_id`,`nm`) AS ( SELECT `Id`,`parent_id`,`Name` as `nm` FROM `categories` WHERE `Id` = ? UNION ALL SELECT `$recursive$`.`Id`,`$recursive$`.`parent_id`,`$recursive$`.`Name` as `nm` FROM `categories` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
    );
  });

  it('names a selectCondition() column by its alias', async () => {
    const result = (await recursive())()
      .selectCondition('isRoot', function (this: { whereNull(column: string): unknown }) {
        this.whereNull('parent_id');
      })
      .toDB();

    expect(result.expression).to.contain('WITH RECURSIVE recursive_cte(`Id`,`parent_id`,`isRoot`) AS ( SELECT `Id`,`parent_id`,CASE WHEN `parent_id` IS NULL THEN 1 ELSE 0 END AS `isRoot` FROM `categories`');
  });
});
