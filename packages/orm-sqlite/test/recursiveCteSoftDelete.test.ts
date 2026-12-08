import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Archived, BelongsTo, Connection, HasMany, HasManyToMany, ICompilerOutput, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation, SingleRelation, SoftDelete } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rsd_node')
class RsdNode extends ModelBase<RsdNode> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Recursive()
  @HasMany('RsdNode', { foreignKey: 'parent_id' })
  public Children: Relation<RsdNode, RsdNode>;
}

@Connection('sqlite')
@Model('rsd_folder')
class RsdFolder extends ModelBase<RsdFolder> {
  @Primary()
  public Id: number;

  public Name: string;

  @Archived()
  public ArchivedAt: DateTime;
}

@Connection('sqlite')
@Model('rsd_plain')
class RsdPlain extends ModelBase<RsdPlain> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('rsd_branch')
class RsdBranch extends ModelBase<RsdBranch> {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @BelongsTo('RsdBranch', 'parent_id', 'Id')
  public Parent: SingleRelation<RsdBranch>;
}

@Connection('sqlite')
@Model('rsd_shelf')
class RsdShelf extends ModelBase<RsdShelf> {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @Archived()
  public ArchivedAt: DateTime;

  @BelongsTo('RsdShelf', 'parent_id', 'Id')
  public Parent: SingleRelation<RsdShelf>;
}

@Connection('sqlite')
@Model('rsd_graph_link')
class RsdGraphLink extends ModelBase<RsdGraphLink> {
  @Primary()
  public Id: number;

  public from_id: number;

  public to_id: number;
}

@Connection('sqlite')
@Model('rsd_graph')
class RsdGraph extends ModelBase<RsdGraph> {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @HasManyToMany(RsdGraphLink, 'RsdGraph', { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelSourcePk: 'from_id', junctionModelTargetPk: 'to_id' })
  public Links: Relation<RsdGraph, RsdGraph>;
}

const STAMP = '2026-01-01T00:00:00.000Z';

// root -> a (deleted) -> a1 ; root -> b -> b1 (deleted), b2
const TREE = `(1, NULL, 'root', NULL), (2, 1, 'a', '${STAMP}'), (3, 1, 'b', NULL), (4, 2, 'a1', NULL), (5, 3, 'b1', '${STAMP}'), (6, 3, 'b2', NULL)`;

const names = (rows: Array<{ Name: string }>) => rows.map((r) => r.Name).sort();

// Model.populate() returns an untyped select.
function targetNames(rows: ModelBase<unknown>[]): string[] {
  return names(
    rows.map((r) => {
      if (!(r instanceof RsdBranch || r instanceof RsdShelf || r instanceof RsdGraph)) throw new Error(`unexpected row ${String(r)}`);
      return r;
    }),
  );
}

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return (Array.isArray(out) ? out[0] : out).expression ?? '';
}

describe('sqlite recursive CTE of a soft-deleted or archived model', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE rsd_node (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, DeletedAt TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_folder (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, ArchivedAt TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_branch (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, DeletedAt TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_shelf (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, ArchivedAt TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_graph (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, DeletedAt TEXT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_graph_link (Id INTEGER PRIMARY KEY, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb('CREATE TABLE rsd_plain (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb(`INSERT INTO rsd_node VALUES ${TREE}`, [], QueryContext.Insert);
    await connection.executeOnDb(`INSERT INTO rsd_folder VALUES ${TREE}`, [], QueryContext.Insert);
    await connection.executeOnDb(`INSERT INTO rsd_branch VALUES ${TREE}`, [], QueryContext.Insert);
    await connection.executeOnDb(`INSERT INTO rsd_shelf VALUES ${TREE}`, [], QueryContext.Insert);
    await connection.executeOnDb(`INSERT INTO rsd_graph VALUES ${TREE}`, [], QueryContext.Insert);
    await connection.executeOnDb('INSERT INTO rsd_graph_link VALUES (1, 3, 1)', [], QueryContext.Insert);
    await connection.executeOnDb("INSERT INTO rsd_plain VALUES (1, NULL, 'root'), (2, 1, 'a'), (3, 2, 'a1')", [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [RsdNode, RsdFolder, RsdBranch, RsdShelf, RsdGraph, RsdGraphLink, RsdPlain] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('withRecursive() returns neither a soft-deleted node nor the nodes under it', async () => {
    expect(names(await RsdNode.query().withRecursive('parent_id', 'Id').where('Id', 1))).to.deep.eq(['b', 'b2', 'root']);
  });

  it('the soft-delete filter confines both members of the statement, the where only the anchor', () => {
    expect(sql(RsdNode.query().withRecursive('parent_id', 'Id').where('Id', 1))).to.eq(
      'WITH RECURSIVE recursive_cte AS ( SELECT * FROM `rsd_node` WHERE `DeletedAt` IS NULL AND `Id` = ? UNION ALL SELECT `$recursive$`.* FROM `rsd_node` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` WHERE `$recursive$`.`DeletedAt` IS NULL ) SELECT * FROM recursive_cte',
    );
  });

  it('withRecursive() of an @Archived model returns neither an archived node nor the nodes under it', async () => {
    expect(names(await RsdFolder.query().withRecursive('parent_id', 'Id').where('Id', 1))).to.deep.eq(['b', 'b2', 'root']);
  });

  it('withDeleted() walks every row', async () => {
    expect(names(await RsdNode.query().withDeleted().withRecursive('parent_id', 'Id').where('Id', 1))).to.deep.eq(['a', 'a1', 'b', 'b1', 'b2', 'root']);
  });

  it('a condition of the caller on DeletedAt picks the anchor rows only', async () => {
    expect(names(await RsdNode.query().withDeleted().whereNotNull('DeletedAt').withRecursive('parent_id', 'Id'))).to.deep.eq(['a', 'a1', 'b1']);
  });

  it('the owner key of a lazy populate picks the anchor rows only, the soft-delete filter confines the walk', async () => {
    const root = await RsdNode.where('Id', 1).first();
    if (!root) throw new Error('row 1 is missing');

    await root.Children.populate(function () {
      this.withRecursive('parent_id', 'Id');
    });

    expect(names([...root.Children])).to.deep.eq(['b', 'b2']);
  });

  it('Model.populate() of a belongs-to target walks no soft-deleted row nor the rows under it', async () => {
    const b = await RsdBranch.where('Id', 3).first();
    if (!b) throw new Error('row 3 is missing');

    expect(targetNames(await RsdBranch.populate('Parent', b).withRecursive('parent_id', 'Id'))).to.deep.eq(['b', 'b2', 'root']);
  });

  it('Model.populate() of an @Archived belongs-to target walks no archived row nor the rows under it', async () => {
    expect(targetNames(await RsdShelf.populate('Parent', 3).withRecursive('parent_id', 'Id'))).to.deep.eq(['b', 'b2', 'root']);
  });

  it('Model.populate() of a many-to-many target walks no soft-deleted row nor the rows under it', async () => {
    // b (3) links to root (1): the anchor is root
    expect(targetNames(await RsdGraph.populate('Links', 3).withRecursive('parent_id', 'Id'))).to.deep.eq(['b', 'b2', 'root']);
  });

  it('a model without soft delete compiles the statement it compiled before', () => {
    expect(sql(RsdPlain.query().withRecursive('parent_id', 'Id').where('Id', 1))).to.eq(
      'WITH RECURSIVE recursive_cte AS ( SELECT * FROM `rsd_plain` WHERE `Id` = ? UNION ALL SELECT `$recursive$`.* FROM `rsd_plain` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` ) SELECT * FROM recursive_cte',
    );
  });
});
