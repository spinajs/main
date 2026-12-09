import 'mocha';
import { expect } from 'chai';

import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { ICompilerOutput, Orm, QueryContext, outer } from '@spinajs/orm';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

function single(output: ICompilerOutput | ICompilerOutput[]): ICompilerOutput {
  if (Array.isArray(output)) throw new Error('one statement expected');
  return output;
}

describe('setAlias() of an update or a delete', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    await DI.resolve(Configuration);
    const orm = await DI.resolve(Orm);
    const driver = orm.Connections.get('sqlite');
    if (!(driver instanceof SqliteOrmDriver)) throw new Error('no sqlite connection');
    connection = driver;

    await connection.executeOnDb('CREATE TABLE sau_items (Id INTEGER PRIMARY KEY, Sku TEXT)', [], QueryContext.Schema);
    for (const id of [1, 2, 3, 4, 5]) {
      await connection.executeOnDb('INSERT INTO sau_items (Id, Sku) VALUES (?, ?)', [id, `s${id}`], QueryContext.Insert);
    }
  });

  afterEach(() => {
    DI.clearCache();
  });

  const skus = async () => {
    const rows = await connection.executeOnDb('SELECT Id, Sku FROM sau_items ORDER BY Id', [], QueryContext.Select);
    return (rows as Array<{ Id: number; Sku: string }>).map((r) => `${r.Id}:${r.Sku}`);
  };

  // whereBetween(), also inside a group, stamps the alias it was written under; where() reads it live
  it('an update compiles every column reference with the new alias and changes the narrowed rows only', async () => {
    const update = connection
      .update()
      .in('sau_items')
      .setAlias('a')
      .update({ Sku: 'x' })
      .whereBetween('Id', [1, 4])
      .where(function () {
        this.whereBetween('Id', [0, 3]);
      })
      .setAlias('x');

    const sql = single(update.toDB()).expression;
    expect(sql).to.not.contain('`a`');
    expect(sql).to.equal('UPDATE `sau_items` as `x` SET `Sku` = ? WHERE `x`.`Id` BETWEEN ? AND ? AND ( `x`.`Id` BETWEEN ? AND ? )');

    await update;

    expect(await skus()).to.deep.equal(['1:x', '2:x', '3:x', '4:s4', '5:s5']);
  });

  it('a delete compiles every column reference with the new alias and deletes the narrowed rows only', async () => {
    const del = connection
      .del()
      .from('sau_items')
      .setAlias('a')
      .whereBetween('Id', [1, 4])
      .where(function () {
        this.whereBetween('Id', [0, 3]);
      })
      .setAlias('x');

    const sql = single(del.toDB()).expression;
    expect(sql).to.not.contain('`a`');
    expect(sql).to.contain('`x`.`Id` BETWEEN ? AND ? AND ( `x`.`Id` BETWEEN ? AND ? )');

    await del;

    expect(await skus()).to.deep.equal(['4:s4', '5:s5']);
  });

  // a re-stamp reaching into the sub-select would make its correlation `x`.`Id` = `x`.`Id` and delete every row
  it('a delete keeps the alias of a correlated sub-select after setAlias()', async () => {
    const del = connection
      .del()
      .from('sau_items')
      .setAlias('a')
      .whereExist(connection.select().from('sau_items', 'k').whereBetween('Id', [1, 2]).whereColumn('Id', '=', outer('Id')))
      .setAlias('x');

    const sql = single(del.toDB()).expression;
    expect(sql).to.not.contain('`a`');
    expect(sql).to.contain('`k`.`Id` BETWEEN ? AND ?');
    expect(sql).to.contain('`k`.`Id` = `x`.`Id`');

    await del;

    expect(await skus()).to.deep.equal(['3:s3', '4:s4', '5:s5']);
  });
});
