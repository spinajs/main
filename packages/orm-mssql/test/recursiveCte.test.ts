import 'mocha';
import { expect } from 'chai';
import _ from 'lodash';

import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { Connection, HasMany, CatalogReader, IColumnDescriptor, Model, ModelBase, Orm, OrmDriver, Primary, Recursive, Relation, SchemaQueryBuilder, SelectQueryBuilder, _prepareColumnDesc } from '@spinajs/orm';
import '@spinajs/log';

import { MsSqlCatalogReader, MsSqlOrmDriver } from '../src/index.js';
import { mergeArrays } from './util.js';

const options = { Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' };

// Not async: a builder is thenable, so an async function returning one would run it.
const query = (driver: MsSqlOrmDriver) => driver.Container.resolve(SelectQueryBuilder, [driver]);
const mssqlDriver = () => DI.child().resolve(MsSqlOrmDriver, [options]);

describe('mssql recursive CTE compile', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  it('compiles a walk with columns to the T-SQL form, limited to 1000 levels', async () => {
    const result = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).toDB();

    expect(result.expression).to.eq(
      'WITH recursive_cte([Id],[parent_id]) AS ( SELECT [Id],[parent_id] FROM [categories] UNION ALL SELECT [$recursive$].[Id],[$recursive$].[parent_id] FROM [categories] as [$recursive$] INNER JOIN [recursive_cte] as [$recursive_cte$] ON [$recursive$].[parent_id] = [$recursive_cte$].[Id] ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)',
    );
    expect(result.bindings).to.deep.eq([]);
  });

  it('filters the anchor only, with the CTE reference never qualified', async () => {
    const result = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', 1).toDB();

    expect(result.expression).to.eq(
      'WITH recursive_cte([Id],[parent_id]) AS ( SELECT [Id],[parent_id] FROM [categories] WHERE [Id] = ? UNION ALL SELECT [$recursive$].[Id],[$recursive$].[parent_id] FROM [categories] as [$recursive$] INNER JOIN [recursive_cte] as [$recursive_cte$] ON [$recursive$].[parent_id] = [$recursive_cte$].[Id] ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)',
    );
    expect(result.bindings).to.deep.eq([1]);
  });

  it('keeps the anchor bindings in order', async () => {
    const result = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).where('Id', '>=', 2).where('Id', '<=', 3).toDB();

    expect(result.bindings).to.deep.eq([2, 3]);
  });

  it('refuses joins before the dialect compiles them', async () => {
    const driver = await DI.child().resolve(MsSqlOrmDriver, [{ Name: 'mssql-recursive-compile', Driver: 'orm-driver-mssql', Database: 'test' }]);

    const query = driver.Container.resolve(SelectQueryBuilder, [driver]).withRecursive('parent_id', 'Id').from('categories').leftJoin({ joinTable: 'tags', joinTableAlias: 't', joinTableForeignKey: 'category_id', sourceTablePrimaryKey: 'Id', joinTableDriver: driver });

    expect(() => query.toDB()).to.throw(NotSupported, 'joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of categories: load the joined rows with a query of their own');
  });

  it('writes no column list and selects the recursing table only when no column is selected', async () => {
    const result = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').where('Id', 1).toDB();

    expect(result.expression).to.eq(
      'WITH recursive_cte AS ( SELECT * FROM [categories] WHERE [Id] = ? UNION ALL SELECT [$recursive$].* FROM [categories] as [$recursive$] INNER JOIN [recursive_cte] as [$recursive_cte$] ON [$recursive$].[parent_id] = [$recursive_cte$].[Id] ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)',
    );
  });

  it('refuses paging before the dialect compiles it', async () => {
    const builder = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').skip(1);

    expect(() => builder.toDB()).to.throw(NotSupported, 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of categories');
  });

  it('refuses ordering before the dialect compiles it', async () => {
    const builder = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').orderByDescending('Id');

    expect(() => builder.toDB()).to.throw(NotSupported, 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of categories: sort the rows in code');
  });

  it('refuses aggregates before the dialect compiles them', async () => {
    const builder = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').min('Id', 'mn');

    expect(() => builder.toDB()).to.throw(NotSupported, 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of categories: aggregate the rows in code');
  });

  it('refuses distinct(), which T-SQL forbids in the recursive member', async () => {
    const builder = query(await mssqlDriver()).withRecursive('parent_id', 'Id').from('categories').columns(['Id', 'parent_id']).distinct();

    expect(() => builder.toDB()).to.throw(NotSupported, 'distinct() is not supported on a recursive CTE query of categories on SQL Server, which forbids DISTINCT in the recursive member: remove duplicate rows in code');
  });
});

describe('mssql recursive CTE inside another statement', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  const walk = (driver: MsSqlOrmDriver) => query(driver).withRecursive('parent_id', 'Id').from('categories').columns(['Id']).where('Id', 1);

  it('keeps the recursion limit on a recursive select that is the statement', async () => {
    const result = walk(await mssqlDriver()).toDB();

    expect(result.expression).to.match(/^WITH recursive_cte\(\[Id\]\) AS \( .* \) SELECT \* FROM recursive_cte OPTION \(MAXRECURSION 1000\)$/);
  });

  it('refuses a recursive select as a whereIn() sub-select, where T-SQL allows no WITH', async () => {
    const driver = await mssqlDriver();
    const outer = query(driver).from('products').whereIn('category_id', walk(driver));

    expect(() => outer.toDB()).to.throw(NotSupported, 'a recursive CTE query of categories cannot be a sub-select (whereIn / whereExist) on SQL Server');
  });

  it('refuses a recursive select as a whereExist() sub-select', async () => {
    const driver = await mssqlDriver();
    const outer = query(driver).from('products').whereExist(walk(driver));

    expect(() => outer.toDB()).to.throw(NotSupported, 'cannot be a sub-select (whereIn / whereExist) on SQL Server');
  });

  it('refuses a recursive select in a clone of the outer query', async () => {
    const driver = await mssqlDriver();
    const outer = query(driver).from('products').whereIn('category_id', walk(driver)).clone();

    expect(() => outer.toDB()).to.throw(NotSupported, 'cannot be a sub-select (whereIn / whereExist) on SQL Server');
  });

  it('refuses a recursive select as a view body, which cannot carry the recursion limit', async () => {
    const driver = await mssqlDriver();
    const view = driver.Container.resolve(SchemaQueryBuilder, [driver]).createView('category_tree', (v) => {
      v.as((select) => {
        select.withRecursive('parent_id', 'Id').from('categories').columns(['Id']);
      });
    });

    expect(() => view.toDB()).to.throw(NotSupported, 'a recursive CTE query of categories cannot be the body of view category_tree on SQL Server');
  });
});

/** The real driver without a server: it records what it would send and answers every query with the root row. */
class RecordingMsSqlDriver extends MsSqlOrmDriver {
  public sent: string[] = [];

  public async executeOnDb(stmt: string): Promise<any> {
    this.sent.push(stmt);
    return [{ Id: 1, parent_id: null, Name: 'root' }];
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }

  public async tableInfo(_name?: string, _schema?: string): Promise<IColumnDescriptor[]> {
    return [
      _prepareColumnDesc({ Name: 'Id', Type: 'int', NativeType: 'int', PrimaryKey: true }),
      _prepareColumnDesc({ Name: 'parent_id', Type: 'int', NativeType: 'int', Nullable: true }),
      _prepareColumnDesc({ Name: 'Name', Type: 'nvarchar', NativeType: 'nvarchar' }),
    ];
  }

  public resolve(): void {
    super.resolve();
    this.Container.register(RecordingMsSqlCatalog).as(CatalogReader);
  }
}

/** Answers schema().tableInfo() from the fake's own tableInfo(). */
@NewInstance()
class RecordingMsSqlCatalog extends MsSqlCatalogReader {
  protected declare driver: RecordingMsSqlDriver;

  public tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return this.driver.tableInfo(name, schema);
  }
}

class RecursivePopulateConf extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    _.mergeWith(
      this.Config,
      {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-mssql-recursive-recording', Name: 'mssql-recursive-populate', Database: 'test' }] },
      },
      mergeArrays,
    );
  }
}

@Connection('mssql-recursive-populate')
@Model('rc_category')
class RcPinCategory extends ModelBase<RcPinCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('RcPinCategory', { foreignKey: 'parent_id' })
  public Children: Relation<RcPinCategory, RcPinCategory>;
}

describe('mssql recursive populate compile', function () {
  this.timeout(15000);

  beforeEach(async () => {
    DI.clearCache();
    DI.register(RecursivePopulateConf).as(Configuration);
    DI.register(RecordingMsSqlDriver).as('orm-driver-mssql-recursive-recording');
    await DI.resolve(Orm);
  });

  afterEach(() => {
    DI.unregister(RecursivePopulateConf);
    DI.clearCache();
  });

  it('loads a @Recursive() @HasMany tree with the T-SQL form', async () => {
    await RcPinCategory.query().where('Id', 1).populate('Children');

    const driver = DI.get(Orm)!.Connections.get('mssql-recursive-populate') as RecordingMsSqlDriver;
    expect(driver.sent).to.have.length(2);
    // The select list is left out of the pin: how the relation aliases its columns is the orm's business.
    expect(driver.sent[1]).to.match(/^WITH recursive_cte\(\[Id\],\[parent_id\],\[Name\]\) AS \( SELECT .* FROM \[test\]\.\[dbo\]\.\[rc_category\] as \[#Children#\] WHERE \[#Children#\]\.\[Id\] IN \(\?\) UNION ALL SELECT /);
    expect(driver.sent[1]).to.contain(' FROM [test].[dbo].[rc_category] as [$recursive$] INNER JOIN [recursive_cte] as [$recursive_cte$] ON [$recursive$].[parent_id] = [$recursive_cte$].[Id] ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)');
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
