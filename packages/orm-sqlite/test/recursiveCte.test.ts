import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { Connection, extractModelDescriptor, GroupByQueryCompiler, HasMany, Model, ModelBase, Orm, Primary, QueryContext, QueryMiddleware, Recursive, RecursiveQueryCompiler, Relation, SelectQueryBuilder, SortOrder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rc_category')
class RcCategory extends ModelBase<RcCategory> {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number | null;

  @Recursive()
  @HasMany('RcCategory', { foreignKey: 'parent_id' })
  public Children: Relation<RcCategory, RcCategory>;
}

/** Its table is created after the Orm boots and never reflected, so its descriptor has no columns. */
@Connection('sqlite')
@Model('rc_bare')
class RcBare extends ModelBase<RcBare> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('RcBare', { foreignKey: 'parent_id' })
  public Children: Relation<RcBare, RcBare>;
}

const names = (category: { Name: string; Children: Iterable<unknown> }): string[] => [category.Name, ...[...category.Children].flatMap((c) => names(c as typeof category))];

const TABLE_COLUMNS = ['Id', 'Name', 'parent_id'];

async function bootWithTree(schema: string | undefined): Promise<{ orm: Orm; connection: SqliteOrmDriver }> {
  DI.register(ConnectionConf).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

  const orm = await DI.resolve(Orm);
  const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
  const prefix = schema ? `${schema}.` : '';

  if (schema) {
    await connection.executeOnDb(`ATTACH DATABASE ':memory:' AS ${schema}`, [], QueryContext.Schema);
  }
  for (const table of ['rc_category', 'rc_bare']) {
    await connection.executeOnDb(`CREATE TABLE ${prefix}${table} (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL)`, [], QueryContext.Schema);
    await connection.executeOnDb(`INSERT INTO ${prefix}${table} VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 1, 'b'), (4, 2, 'a1'), (5, NULL, 'other root')`, [], QueryContext.Insert);
  }
  if (schema) {
    connection.Options.Database = schema;
  }

  return { orm, connection };
}

/** The rows the server returned for the recursive statement, before hydration. */
async function recursiveRows(spy: sinon.SinonSpy): Promise<Array<Record<string, unknown>>> {
  const index = spy.args.findIndex((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));
  expect(index, 'a recursive statement was sent').to.be.greaterThan(-1);
  return (await spy.returnValues.at(index)) as Array<Record<string, unknown>>;
}

describe('sqlite recursive CTE on a connection with an attached database', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    const booted = await bootWithTree('s');
    connection = booted.connection;
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
  });

  afterEach(() => {
    sinon.restore();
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

  it('walks a tree with withRecursive() and no selected column, rows of the table columns only', async () => {
    const rows = await connection.select().from('rc_category').withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });

  it('populates a @Recursive() relation of a model whose table info is empty', async () => {
    const spy = sinon.spy(connection, 'executeOnDb');

    const roots = await RcBare.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const rows = await recursiveRows(spy);
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });
});

describe('sqlite recursive CTE with paging', function () {
  this.timeout(25000);

  const PAGING = 'paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of rc_category: filter the anchor rows instead';

  let connection: SqliteOrmDriver;
  let sent: sinon.SinonSpy;

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    connection = booted.connection;
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
    sent = sinon.spy(connection, 'executeOnDb');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  async function refusal(query: PromiseLike<unknown>): Promise<unknown> {
    try {
      await query;
    } catch (err) {
      return err;
    }
    return undefined;
  }

  const recursive = () => RcCategory.query().withRecursive('parent_id', 'Id').where('Id', 1);
  const recursiveSent = () => sent.args.some((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));

  for (const [name, run] of [
    ['take()', () => recursive().take(2)],
    ['skip()', () => recursive().skip(1)],
    ['first()', () => recursive().first()],
    ['selectCount()', () => recursive().selectCount()],
    ['paginate()', () => recursive().paginate({ orderBy: [['Id', 'asc']], limit: 2 })],
  ] as const) {
    it(`refuses ${name} when awaited, before anything is sent`, async () => {
      const err = await refusal(run());

      expect(err).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(PAGING);
      expect(recursiveSent()).to.eq(false);
    });
  }

  it('still loads a recursive relation under an owner query with first()', async () => {
    const root = await RcCategory.query().where('Id', 1).populate('Children').first();

    expect(names(root).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });
});

describe('sqlite recursive CTE with ordering', function () {
  this.timeout(25000);

  const ORDERING = 'ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of rc_category: sort the rows in code';

  let connection: SqliteOrmDriver;
  let sent: sinon.SinonSpy;

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    connection = booted.connection;
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
    sent = sinon.spy(connection, 'executeOnDb');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  async function refusal(query: PromiseLike<unknown>): Promise<unknown> {
    try {
      await query;
    } catch (err) {
      return err;
    }
    return undefined;
  }

  const recursive = () => RcCategory.query().withRecursive('parent_id', 'Id').where('Id', 1);
  const recursiveSent = () => sent.args.some((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));

  for (const [name, run] of [
    ['orderBy()', () => recursive().orderBy('Name')],
    ['orderByDescending()', () => recursive().orderByDescending('Name')],
    ['order()', () => recursive().order('Name', SortOrder.DESC)],
    ['a sort in a recursive populate callback', () => RcCategory.query().where('Id', 1).populate('Children', function () { this.orderBy('Name'); })],
  ] as const) {
    it(`refuses ${name} when awaited, before anything recursive is sent`, async () => {
      const err = await refusal(run());

      expect(err).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(ORDERING);
      expect(recursiveSent()).to.eq(false);
    });
  }

  it('still loads a sorted owner query with its recursive relation', async () => {
    const roots = await RcCategory.query().whereNull('parent_id').orderByDescending('Name').populate('Children');

    expect(roots.map((r) => r.Name)).to.deep.eq(['root', 'other root']);
    expect(names(roots[0]).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
  });

  it('still walks a tree with distinct() and selected columns', async () => {
    const rows = await connection.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').where('Id', 1).distinct().asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
  });
});

describe('sqlite recursive CTE with aggregates', function () {
  this.timeout(25000);

  const AGGREGATES = 'aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of rc_category: aggregate the rows in code';

  let connection: SqliteOrmDriver;
  let sent: sinon.SinonSpy;

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    connection = booted.connection;
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
    sent = sinon.spy(connection, 'executeOnDb');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  async function refusal(query: PromiseLike<unknown>): Promise<unknown> {
    try {
      await query;
    } catch (err) {
      return err;
    }
    return undefined;
  }

  const recursive = () => connection.select().from('rc_category').withRecursive('parent_id', 'Id').where('Id', 1);
  const recursiveSent = () => sent.args.some((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));

  for (const [name, run] of [
    ['count()', () => recursive().count().asRaw()],
    ["count('Id')", () => recursive().count('Id').asRaw()],
    ['min()', () => recursive().min('Id', 'mn').asRaw()],
    ['max()', () => recursive().max('Id', 'mx').asRaw()],
    ['sum()', () => recursive().sum('Id', 'sm').asRaw()],
    ['avg()', () => recursive().avg('Id', 'av').asRaw()],
    ['groupBy()', () => recursive().columns(['parent_id']).groupBy('parent_id').asRaw()],
  ] as const) {
    it(`refuses ${name} when awaited, before anything recursive is sent`, async () => {
      const err = await refusal(run());

      expect(err, (err as Error | undefined)?.message).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(AGGREGATES);
      expect(recursiveSent()).to.eq(false);
    });
  }

  it('refuses a HAVING condition when awaited, before anything recursive is sent', async () => {
    const column = extractModelDescriptor(RcCategory)!.Columns.find((c) => c.Name === 'Name')!;
    column.Aggregate = true;
    try {
      const err = await refusal(RcCategory.query().withRecursive('parent_id', 'Id').where('Name', 'root'));

      expect(err, (err as Error | undefined)?.message).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(AGGREGATES);
      expect(recursiveSent()).to.eq(false);
    } finally {
      column.Aggregate = false;
    }
  });

  it('keeps the paging message for a paged, sorted and counted query', async () => {
    const err = await refusal(recursive().count().orderBy('Id').take(2).asRaw());

    expect((err as Error).message).to.match(/^paging \(take \/ skip \/ first \/ selectCount \/ paginate\)/);
  });

  it('still aggregates and groups a plain query', async () => {
    expect(await connection.select().from('rc_category').count().asRaw()).to.deep.eq([{ count: 5 }]);
    expect(await RcCategory.query().selectCount()).to.eq(5);
    expect((await connection.select().from('rc_category').columns(['parent_id']).groupBy('parent_id').asRaw<Array<{ parent_id: number | null }>>()).map((r) => r.parent_id)).to.have.members([null, 1, 2]);
  });

  it('still counts an owner query with a recursive relation populated', async () => {
    expect(await RcCategory.query().whereNull('parent_id').populate('Children').selectCount()).to.eq(2);
  });
});

describe('sqlite recursive CTE without selected columns on the main database', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    connection = (await bootWithTree(undefined)).connection;
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('walks a tree with withRecursive(), rows of the table columns only', async () => {
    const rows = await connection.select().from('rc_category').withRecursive('parent_id', 'Id').where('Id', 1).asRaw<Array<Record<string, unknown>>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([1, 2, 3, 4]);
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });

  it('populates a @Recursive() relation of a model whose table info is empty', async () => {
    const spy = sinon.spy(connection, 'executeOnDb');

    const roots = await RcBare.query().where('Id', 1).populate('Children');

    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const rows = await recursiveRows(spy);
    expect(rows.map((r) => Object.keys(r).sort())).to.deep.eq(rows.map(() => TABLE_COLUMNS));
  });
});

describe('sqlite @Recursive() populate of owners that are not roots', function () {
  this.timeout(25000);

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  /** `root → [a → [a1], b]`, children sorted by name: the order of a recursive walk is the server's. */
  const shape = (category: { Name: string; Children: Iterable<unknown> }): string => {
    const children = [...category.Children].map((c) => shape(c as typeof category)).sort();
    return children.length ? `${category.Name} → [${children.join(', ')}]` : category.Name;
  };

  it('gives an owner with a parent its own subtree', async () => {
    const owners = await RcCategory.query().where('Id', 2).populate('Children');

    expect(owners.map(shape)).to.deep.eq(['a → [a1]']);
  });

  it('gives every owner of a whole table its own subtree', async () => {
    const owners = await RcCategory.query().populate('Children');

    expect(owners.map(shape).sort()).to.deep.eq(['a → [a1]', 'a1', 'b', 'other root', 'root → [a → [a1], b]']);
  });

  it('gives an owner whose own row the callback filters out an empty list', async () => {
    const [a] = await RcCategory.query()
      .where('Id', 2)
      .populate('Children', function () {
        this.where('Name', '!=', 'a');
      });

    expect([...a.Children]).to.deep.eq([]);
  });
});

describe('sqlite recursive CTE whose anchor holds a sub-query', function () {
  this.timeout(25000);

  const embeddedTables: string[] = [];

  class SkipB extends QueryMiddleware {
    public afterQueryCreation(): void {}

    public beforeQueryExecution(query: QueryBuilder): void {
      if (!(query instanceof SelectQueryBuilder) || query.CorrelationSource === undefined) return;
      embeddedTables.push(query.Table);
      query.where('Name', '!=', 'b');
    }
  }

  let connection: SqliteOrmDriver;

  before(() => {
    DI.register(SkipB).as(QueryMiddleware);
  });

  after(() => {
    DI.unregister(SkipB);
  });

  beforeEach(async () => {
    embeddedTables.length = 0;
    connection = (await bootWithTree(undefined)).connection;
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('runs the hooks of the sub-query once, and the copies the build makes carry what they wrote', async () => {
    const children = connection.select().from('rc_category').select('Id').where('parent_id', 1);

    const rows = await connection.select().from('rc_category').columns(['Id', 'parent_id', 'Name']).withRecursive('parent_id', 'Id').whereIn('Id', children).asRaw<Array<{ Id: number }>>();

    expect(rows.map((r) => r.Id).sort()).to.deep.eq([2, 4]);
    expect(embeddedTables).to.deep.eq(['rc_category']);
  });
});

describe('sqlite parent chain of a node, walked up with withRecursive()', function () {
  this.timeout(25000);

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('loads the parent chain of a leaf: its parent and the root', async () => {
    const [leaf] = await RcCategory.query().where('Id', 4);

    const chain = await RcCategory.query().where('Id', leaf.parent_id).withRecursive('Id', 'parent_id');

    expect(chain.map((c) => c.Name)).to.have.members(['a', 'root']);
    expect(chain).to.have.length(2);
  });

  it('loads an empty parent chain for a root', async () => {
    const [root] = await RcCategory.query().where('Id', 1);

    const chain = await RcCategory.query().where('Id', root.parent_id).withRecursive('Id', 'parent_id');

    expect(chain).to.deep.eq([]);
  });
});

describe('sqlite driver sub-compiler tokens', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    const booted = await bootWithTree(undefined);
    connection = booted.connection;
    await booted.orm.reloadTableInfo({ models: [RcCategory] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('registers no RecursiveQueryCompiler or GroupByQueryCompiler: the select compiler mixes both in', async () => {
    expect(connection.Container.hasRegistered(RecursiveQueryCompiler, false)).to.eq(false);
    expect(connection.Container.hasRegistered(GroupByQueryCompiler, false)).to.eq(false);

    const roots = await RcCategory.query().where('Id', 1).populate('Children');
    expect(roots.flatMap(names).sort()).to.deep.eq(['a', 'a1', 'b', 'root']);
    const groups = await connection.select().from('rc_category').columns(['parent_id']).groupBy('parent_id').asRaw<Array<{ parent_id: number | null }>>();
    expect(groups.map((r) => r.parent_id)).to.have.members([null, 1, 2]);
  });
});
