import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, InsertQueryBuilder, Model, ModelBase, Primary, QueryContext, createQuery } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('iov_row')
class IovRow extends ModelBase<IovRow> {
  @Primary()
  public Id: number;

  public Name: string | null;

  public Stamp: string;
}

describe('sqlite insert of rows where one leaves a column out', function () {
  this.timeout(20000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    const driver = db().Connections.get('sqlite');
    if (!(driver instanceof SqliteOrmDriver)) {
      throw new Error('the sqlite connection is not booted');
    }
    await driver.executeOnDb("CREATE TABLE iov_row (Id INTEGER PRIMARY KEY, Name TEXT NULL, Stamp TEXT NOT NULL DEFAULT (lower('X')))", [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  after(() => DI.clearCache());

  const insert = (rows: Array<Record<string, unknown>>) => createQuery(IovRow, InsertQueryBuilder).query.values(rows);

  it('writes NULL for a nullable column without a default', () => {
    expect(insert([{ Id: 1, Name: 'a', Stamp: 's' }, { Id: 2, Stamp: 's' }]).toDB()).to.deep.include({
      expression: 'INSERT INTO `iov_row` (`Id`,`Name`,`Stamp`) VALUES (?,?,?),(?,NULL,?)',
      bindings: [1, 'a', 's', 2, 's'],
    });
  });

  it('refuses a column with an expression default and says why', () => {
    expect(() => insert([{ Id: 1, Stamp: 's' }, { Id: 2 }]).toDB())
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.contains('no value for column Stamp that other rows set, and sqlite has no DEFAULT inside VALUES');
  });

  it('escapes the column names of RETURNING', () => {
    expect(insert([{ Id: 1, Stamp: 's' }]).returning(['a`b']).toDB().expression).to.match(/RETURNING `a``b`$/);
  });
});
