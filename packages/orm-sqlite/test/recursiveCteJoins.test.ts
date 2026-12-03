import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { BelongsTo, ColumnStatement, Connection, HasMany, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation, SingleRelation } from '@spinajs/orm';
import type { ICompilerOutput, ISelectQueryBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rj_owner')
class RjOwner extends ModelBase<RjOwner> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('rj_tag')
class RjTag extends ModelBase<RjTag> {
  @Primary()
  public Id: number;

  public category_id: number;
}

@Connection('sqlite')
@Model('rj_category')
class RjCategory extends ModelBase<RjCategory> {
  @Primary()
  public Id: number;

  public parent_id: number | null;

  public owner_id: number | null;

  public Name: string;

  @BelongsTo(RjOwner, 'owner_id')
  public Owner: SingleRelation<RjOwner>;

  @Recursive()
  @HasMany('RjCategory', { foreignKey: 'parent_id' })
  public Children: Relation<RjCategory, RjCategory>;

  @HasMany(RjTag, { foreignKey: 'category_id' })
  public Tags: Relation<RjTag, RjCategory>;
}

interface TreeNode {
  Name: string;
  Children: Iterable<unknown>;
}

/** `root → [a → [a1], b]`, children sorted by name: the order of a recursive walk is the server's. */
const shape = (node: TreeNode): string => {
  const children = [...node.Children].map((c) => shape(c as TreeNode)).sort();
  return children.length ? `${node.Name} → [${children.join(', ')}]` : node.Name;
};

const TREE = 'root → [a → [a1], b]';

const JOINS = 'joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of rj_category: load the joined rows with a query of their own';

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  const out = query.toDB();
  return Array.isArray(out) ? out[0] : out;
}

async function refusal(query: PromiseLike<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (err) {
    return err;
  }
  return undefined;
}

async function bootWithTree(): Promise<SqliteOrmDriver> {
  DI.register(ConnectionConf).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

  const orm = await DI.resolve(Orm);
  const connection = orm.Connections.get('sqlite') as SqliteOrmDriver;

  await connection.executeOnDb('CREATE TABLE rj_owner (Id INTEGER PRIMARY KEY, Name TEXT NOT NULL)', [], QueryContext.Schema);
  await connection.executeOnDb('CREATE TABLE rj_category (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, owner_id INTEGER NULL, Name TEXT NOT NULL)', [], QueryContext.Schema);
  await connection.executeOnDb('CREATE TABLE rj_tag (Id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL)', [], QueryContext.Schema);
  await connection.executeOnDb("INSERT INTO rj_owner VALUES (1, 'ann'), (2, 'bob')", [], QueryContext.Insert);
  await connection.executeOnDb("INSERT INTO rj_category VALUES (1, NULL, 1, 'root'), (2, 1, 1, 'a'), (3, 1, NULL, 'b'), (4, 2, 2, 'a1'), (5, NULL, 2, 'other root')", [], QueryContext.Insert);
  await connection.executeOnDb('INSERT INTO rj_tag VALUES (1, 1), (2, 1), (3, 2), (4, 4), (5, 4)', [], QueryContext.Insert);
  await orm.reloadTableInfo({ models: [RjOwner, RjCategory, RjTag] });

  return connection;
}

describe('sqlite recursive CTE with a belongs-to populate or a join callback', function () {
  this.timeout(25000);

  const MERGE = 'withRecursive() is not supported in a belongs-to populate or a join callback: the recursive query of rj_owner cannot be merged into the query of rj_category; run it on its own';

  let sent: sinon.SinonSpy;

  beforeEach(async () => {
    const connection = await bootWithTree();
    sent = sinon.spy(connection, 'executeOnDb');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  const recursive = () => RjCategory.query().withRecursive('parent_id', 'Id').where('Id', 1);

  // Only a query that still has its CTE reaches the join refusal; a plain select would compile.
  it('a to-one populate keeps the recursive CTE', () => {
    expect(() => compiled(recursive().populate('Owner'))).to.throw(NotSupported, JOINS);
    expect(() => compiled(RjCategory.query().populate('Owner').withRecursive('parent_id', 'Id').where('Id', 1))).to.throw(NotSupported, JOINS);
  });

  it('a join callback keeps the recursive CTE', () => {
    const query = recursive().leftJoin('Owner', function () {
      this.where('Name', 'ann');
    });

    expect(() => compiled(query)).to.throw(NotSupported, JOINS);
  });

  it('a to-one populate on a recursive query no longer resolves with the anchor rows', async () => {
    const err = await refusal(recursive().populate('Owner'));

    expect(err).to.be.instanceOf(NotSupported);
    expect((err as Error).message).to.eq(JOINS);
    expect(sent.called).to.eq(false);
  });

  it('withRecursive() in a belongs-to populate callback is refused', async () => {
    const query = RjCategory.query();
    const err = await refusal(
      query.populate('Owner', function () {
        this.withRecursive('owner_id', 'Id');
      }),
    );

    expect(err).to.be.instanceOf(NotSupported);
    expect((err as Error).message).to.eq(MERGE);
    expect(sent.called).to.eq(false);
    // `*` is what the populate selected on the owner before merging; none of the refused builder's columns arrived.
    expect(query.getColumns().map((c) => (c as ColumnStatement).Column)).to.deep.eq(['*']);
  });

  it("withRecursive() in a join's query callback is refused at the join", () => {
    const join = () =>
      RjCategory.query().leftJoin(
        'Owner',
        function () {
          this.where('Name', 'ann');
        },
        function () {
          this.withRecursive('owner_id', 'Id');
        },
      );

    // A join's builder has no FROM of its own, so the message cannot name its table.
    expect(join).to.throw(NotSupported, /^withRecursive\(\) is not supported in a belongs-to populate or a join callback: /);
  });

  it('still populates the owner of a plain query, with the same text', async () => {
    const query = RjCategory.query().where('Id', 1).populate('Owner');

    expect(compiled(query).expression).to.eq(
      'SELECT `$RjCategory$`.*,`$Owner$`.`Id` as `$Owner$.Id`,`$Owner$`.`Name` as `$Owner$.Name` FROM `rj_category` as `$RjCategory$` LEFT JOIN `rj_owner` as `$Owner$` ON `$RjCategory$`.`owner_id` = `$Owner$`.`Id` WHERE `$RjCategory$`.`Id` = ?',
    );
    const [root] = await query;
    expect(root.Owner.Value?.Name).to.eq('ann');
  });

  it('still counts a plain query with a belongs-to populate', async () => {
    expect(await RjCategory.query().populate('Owner').selectCount()).to.eq(5);
  });

  it('still populates a recursive relation next to a belongs-to one on the owner', async () => {
    const [root] = await RjCategory.query().where('Id', 1).populate('Children').populate('Owner');

    expect(shape(root)).to.eq(TREE);
    expect(root.Owner.Value?.Name).to.eq('ann');
  });
});

describe('sqlite recursive CTE compiled more than once', function () {
  this.timeout(25000);

  beforeEach(async () => {
    await bootWithTree();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  const recursive = () => RjCategory.query().withRecursive('parent_id', 'Id').where('Id', 1);
  const ids = (rows: RjCategory[]) => rows.map((r) => r.Id).sort();

  it('runs a recursive query after toDB()', async () => {
    const query = recursive();
    query.toDB();

    expect(ids(await query)).to.deep.eq([1, 2, 3, 4]);
  });

  it('runs a clone of a compiled recursive query', async () => {
    const query = recursive();
    query.toDB();

    expect(ids(await query.clone())).to.deep.eq([1, 2, 3, 4]);
  });

  it('still populates the tree', async () => {
    const [root] = await RjCategory.query().where('Id', 1).populate('Children');

    expect(shape(root)).to.eq(TREE);
  });
});

describe('sqlite recursive CTE with joins', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;
  let sent: sinon.SinonSpy;

  beforeEach(async () => {
    connection = await bootWithTree();
    sent = sinon.spy(connection, 'executeOnDb');
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  const tags = () => ({ joinTable: 'rj_tag', joinTableAlias: 't', sourceTablePrimaryKey: 'Id', joinTableForeignKey: 'category_id', joinTableDriver: connection });
  const table = () => connection.select().from('rj_category').withRecursive('parent_id', 'Id').where('Id', 1);
  const recursive = () => RjCategory.query().withRecursive('parent_id', 'Id').where('Id', 1);
  const recursiveSent = () => sent.args.some((a) => typeof a[0] === 'string' && a[0].startsWith('WITH RECURSIVE'));

  /** `root(2) → [a(1) → [a1(2)], b(0)]`: each node with the number of its tags. */
  const tagged = (node: TreeNode & { Tags: Iterable<unknown> }): string => {
    const children = [...node.Children].map((c) => tagged(c as typeof node)).sort();
    const own = `${node.Name}(${[...node.Tags].length})`;
    return children.length ? `${own} → [${children.join(', ')}]` : own;
  };

  it('loads a to-many populate inside a recursive populate', async () => {
    const [root] = await RjCategory.query()
      .where('Id', 1)
      .populate('Children', function () {
        this.populate('Tags');
      });

    expect(tagged(root)).to.eq('root(0) → [a(1) → [a1(2)], b(0)]');
  });

  for (const [name, run] of [
    ['a table leftJoin with columns', () => table().columns(['Id', 'parent_id']).leftJoin(tags()).asRaw()],
    ['a table innerJoin with columns', () => table().columns(['Id', 'parent_id']).innerJoin(tags()).asRaw()],
    ['a table leftJoin without columns', () => table().leftJoin(tags()).asRaw()],
    ["leftJoin('Owner') by relation", () => recursive().leftJoin('Owner')],
    ["leftJoin('Owner') with a callback", () => recursive().leftJoin('Owner', function () { this.where('Name', 'ann'); })],
    ["populate('Owner') before withRecursive()", () => RjCategory.query().populate('Owner').withRecursive('parent_id', 'Id').where('Id', 1)],
    ["populate('Owner') with columns", () => recursive().columns(['Id', 'parent_id', 'Name']).populate('Owner')],
    ["populate('Owner') with distinct()", () => recursive().columns(['Id', 'parent_id', 'Name']).distinct().populate('Owner')],
  ] as const) {
    it(`refuses ${name} when awaited, before anything recursive is sent`, async () => {
      const err = await refusal(run());

      expect(err, JSON.stringify(err)).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(JOINS);
      expect(recursiveSent()).to.eq(false);
    });
  }

  for (const [name, callback] of [
    ['a leftJoin', function (this: ISelectQueryBuilder<RjCategory>) { this.leftJoin(tags()); }],
    ['an innerJoin', function (this: ISelectQueryBuilder<RjCategory>) { this.innerJoin(tags()); }],
    ["populate('Owner')", function (this: ISelectQueryBuilder<RjCategory>) { this.populate('Owner'); }],
  ] as const) {
    it(`refuses ${name} in a recursive populate callback`, async () => {
      const err = await refusal(RjCategory.query().where('Id', 1).populate('Children', callback));

      expect(err, JSON.stringify(err)).to.be.instanceOf(NotSupported);
      expect((err as Error).message).to.eq(JOINS);
      expect(recursiveSent()).to.eq(false);
    });
  }

  it('keeps the paging message for a paged query with a join', async () => {
    const err = await refusal(recursive().take(1).leftJoin(tags()));

    expect((err as Error).message).to.match(/^paging \(take \/ skip \/ first \/ selectCount \/ paginate\)/);
  });

  it('still populates a recursive relation and a belongs-to one on the owner', async () => {
    const [root] = await RjCategory.query().where('Id', 1).populate('Children').populate('Owner');

    expect(shape(root)).to.eq(TREE);
    expect(root.Owner.Value?.Name).to.eq('ann');
  });

  it('still populates a recursive relation under an owner query with a join', async () => {
    const [root] = await RjCategory.query().leftJoin('Owner').where('Id', 1).populate('Children');

    const ids = (node: RjCategory): number[] => [node.Id, ...[...node.Children].flatMap((c) => ids(c))];
    expect(ids(root).sort()).to.deep.eq([1, 2, 3, 4]);
  });

  it('still walks a tree with selected columns, with and without distinct()', async () => {
    const ids = (rows: Array<{ Id: number }>) => rows.map((r) => r.Id).sort();

    expect(ids(await table().columns(['Id', 'parent_id', 'Name']).asRaw<Array<{ Id: number }>>())).to.deep.eq([1, 2, 3, 4]);
    expect(ids(await table().columns(['Id', 'parent_id', 'Name']).distinct().asRaw<Array<{ Id: number }>>())).to.deep.eq([1, 2, 3, 4]);
  });

  it('still joins a plain query', async () => {
    const query = connection.select().from('rj_category').columns(['Id']).where('Id', 1).leftJoin(tags());

    expect(compiled(query).expression).to.eq('SELECT `$rj_category$`.`Id` FROM `rj_category` as `$rj_category$` LEFT JOIN `rj_tag` as `t` ON `$rj_category$`.`Id` = `t`.`category_id` WHERE `$rj_category$`.`Id` = ?');
    expect(await query.asRaw()).to.have.length(2);
  });
});
