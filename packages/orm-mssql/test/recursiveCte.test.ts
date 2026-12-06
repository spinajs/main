import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { SelectQueryBuilder } from '@spinajs/orm';
import '@spinajs/log';

import { MsSqlOrmDriver } from '../src/index.js';

// Only the CTE reference is pinned: the rest of the recursive text is not yet valid T-SQL.
describe('mssql recursive CTE compile', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('never qualifies the CTE reference with the database', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const sql = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', 1).toDB().expression;

    expect(sql).to.contain('INNER JOIN [recursive_cte] as [$recursive_cte$] ON [$recursive$].[parent_id] = [$recursive_cte$].[Id]');
    expect(sql).to.not.contain('].[recursive_cte]');
  });

  it('refuses paging before the dialect compiles it', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').skip(1);

    expect(() => query.toDB()).to.throw(NotSupported, 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of categories');
  });

  it('refuses ordering before the dialect compiles it', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').orderByDescending('Id');

    expect(() => query.toDB()).to.throw(NotSupported, 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of categories: sort the rows in code');
  });

  it('refuses aggregates before the dialect compiles them', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').min('Id', 'mn');

    expect(() => query.toDB()).to.throw(NotSupported, 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of categories: aggregate the rows in code');
  });

  it('writes no column list and selects the recursing table only when no column is selected', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const sql = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').where('Id', 1).toDB().expression;

    expect(sql).to.contain(' recursive_cte AS ( SELECT * FROM ');
    expect(sql).to.contain(' UNION ALL SELECT [$recursive$].* FROM ');
  });
});

describe('mssql recursive CTE column list', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  // Returns a factory: a builder is thenable, so an async function returning it would run it.
  const recursive = async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);
    return () => driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', 1);
  };

  it('names an aliased column by its alias', async () => {
    const sql = (await recursive())().select('Name', 'nm').toDB().expression;

    expect(sql).to.contain(' recursive_cte([Id],[parent_id],[nm]) AS ( ');
  });

  it('names a selectCondition() column by its alias', async () => {
    const sql = (await recursive())()
      .selectCondition('isRoot', function (this: { whereNull(column: string): unknown }) {
        this.whereNull('parent_id');
      })
      .toDB().expression;

    expect(sql).to.contain(' recursive_cte([Id],[parent_id],[isRoot]) AS ( ');
  });
});
