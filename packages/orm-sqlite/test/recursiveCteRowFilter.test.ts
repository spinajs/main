import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, HasMany, Model, ModelBase, Orm, Primary, QueryContext, Recursive, Relation } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

@Connection('sqlite')
@Model('rf_node')
class RfNode extends ModelBase<RfNode> {
  @Primary()
  public Id: number;

  public Name: string;

  public owner: string;

  @Recursive()
  @HasMany('RfNode', { foreignKey: 'parent_id' })
  public Children: Relation<RfNode, RfNode>;
}

// root(a) -> x(b) -> y(a) ; root(a) -> c(a)
const TREE = "(1, NULL, 'root', 'a'), (2, 1, 'x', 'b'), (3, 2, 'y', 'a'), (4, 1, 'c', 'a')";

const names = (rows: Array<{ Name: string }>) => rows.map((r) => r.Name).sort();

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): ICompilerOutput {
  const out = query.toDB();
  return Array.isArray(out) ? out[0] : out;
}

/** `owner = value`, marked as a condition of every row the statement reads. */
function ownedBy<Q extends IWhereBuilder<unknown>>(query: Q, value: string): Q {
  query.where('owner', value);
  const condition = query.Statements.at(-1);
  if (condition === undefined) throw new Error('where() added no statement');
  condition.RowFilter = true;
  return query;
}

describe('sqlite recursive CTE, a condition marked RowFilter', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const orm = await DI.resolve(Orm);
    connection = orm.Connections.get('sqlite') as SqliteOrmDriver;
    await connection.executeOnDb('CREATE TABLE rf_node (Id INTEGER PRIMARY KEY, parent_id INTEGER NULL, Name TEXT NOT NULL, owner TEXT NOT NULL)', [], QueryContext.Schema);
    await connection.executeOnDb(`INSERT INTO rf_node VALUES ${TREE}`, [], QueryContext.Insert);
    await orm.reloadTableInfo({ models: [RfNode] });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('confines both members of the statement, the other conditions only the anchor', () => {
    const out = sql(ownedBy(RfNode.query().withRecursive('parent_id', 'Id').where('Id', 1), 'a'));
    expect(out.expression).to.eq(
      'WITH RECURSIVE recursive_cte AS ( SELECT * FROM `rf_node` WHERE `Id` = ? AND `owner` = ? UNION ALL SELECT `$recursive$`.* FROM `rf_node` as `$recursive$` INNER JOIN `recursive_cte` as `$recursive_cte$` ON `$recursive$`.`parent_id` = `$recursive_cte$`.`Id` WHERE `$recursive$`.`owner` = ? ) SELECT * FROM recursive_cte',
    );
    expect(out.bindings).to.deep.eq([1, 'a', 'a']);
  });

  it('stops the walk at a row the marked condition leaves out', async () => {
    expect(names(await ownedBy(RfNode.query().withRecursive('parent_id', 'Id').where('Id', 1), 'a'))).to.deep.eq(['c', 'root']);
  });

  it('an unmarked condition of the caller still picks the anchor rows only', async () => {
    expect(names(await RfNode.query().withRecursive('parent_id', 'Id').where('Id', 1).where('owner', 'a'))).to.deep.eq(['c', 'root', 'x', 'y']);
  });

  it('keeps the marked condition in a select without a model', async () => {
    const query = ownedBy(connection.select<Array<{ Name: string }>>().from('rf_node').withRecursive('parent_id', 'Id').where('Id', 1), 'a');
    expect(names(await query)).to.deep.eq(['c', 'root']);
  });

  it('keeps a marked condition beside the group groupWhere() makes of the others', async () => {
    const query = ownedBy(RfNode.query().withRecursive('parent_id', 'Id').where('Id', 1), 'a').groupWhere();
    expect(sql(query).expression).to.contain('WHERE `$recursive$`.`owner` = ?');
    expect(names(await query)).to.deep.eq(['c', 'root']);
  });

  it('a clone keeps the mark', () => {
    const clone = ownedBy(RfNode.query().where('Id', 1), 'a').clone();
    expect(clone.Statements.at(-1)?.RowFilter).to.eq(true);
    expect(clone.Statements.at(0)?.RowFilter).to.not.eq(true);
  });
});
