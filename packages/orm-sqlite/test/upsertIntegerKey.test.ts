import { DI } from '@spinajs/di';
import { Connection, createQuery, InsertBehaviour, InsertQueryBuilder, Model, ModelBase, Primary, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows } from './uowFixture.js';

@Connection('sqlite')
@Model('uik_invoice')
class UikInvoice extends ModelBase<UikInvoice> {
  @Primary()
  public Id: number;

  public Total: number;
}

@Connection('sqlite')
@Model('uik_account')
class UikAccount extends ModelBase<UikAccount> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

function connection(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return driver;
}

// `INTEGER PRIMARY KEY` makes the column the rowid alias: SQLite gives it no index, so reflection does not report it unique.
describe('sqlite upsert of a model keyed by an INTEGER PRIMARY KEY', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await connection().executeOnDb('CREATE TABLE uik_invoice (Id INTEGER PRIMARY KEY AUTOINCREMENT, Total INTEGER NULL)', [], QueryContext.Schema);
    await connection().executeOnDb('CREATE TABLE uik_account (Id INTEGER PRIMARY KEY, Email TEXT NOT NULL UNIQUE, Name TEXT NULL)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await connection().executeOnDb('DELETE FROM uik_invoice', [], QueryContext.Delete);
    await connection().executeOnDb('INSERT INTO uik_invoice VALUES (1, 10)', [], QueryContext.Insert);
    await connection().executeOnDb('DELETE FROM uik_account', [], QueryContext.Delete);
    await connection().executeOnDb("INSERT INTO uik_account VALUES (1, 'a@x', 'a')", [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('Model.insert(data, InsertOrUpdate) updates the row with the same key', async () => {
    await UikInvoice.insert({ Id: 1, Total: 20 }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('uik_invoice')).to.deep.equal([{ Id: 1, Total: 20 }]);
  });

  it('Model.insert(data, InsertOrUpdate) inserts a row with a new key', async () => {
    await UikInvoice.insert({ Id: 2, Total: 30 }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('uik_invoice')).to.deep.equal([
      { Id: 1, Total: 10 },
      { Id: 2, Total: 30 },
    ]);
  });

  it('Model.insert(data, InsertOrUpdate) of a row without its key still conflicts on the unique column', async () => {
    await UikAccount.insert({ Email: 'a@x', Name: 'b' }, InsertBehaviour.InsertOrUpdate);

    expect(await rows('uik_account')).to.deep.equal([{ Id: 1, Email: 'a@x', Name: 'b' }]);
  });

  it('a model-bound onDuplicate() without columns conflicts on the rowid key', async () => {
    await createQuery(UikInvoice, InsertQueryBuilder).query.values({ Id: 1, Total: 20 }).onDuplicate().update(['Total']);

    expect(await rows('uik_invoice')).to.deep.equal([{ Id: 1, Total: 20 }]);
  });

  it('a model-bound onDuplicate() without columns keeps the unique column of a rowid-keyed model', async () => {
    await createQuery(UikAccount, InsertQueryBuilder).query.values({ Email: 'a@x', Name: 'b' }).onDuplicate().update(['Name']);

    expect(await rows('uik_account')).to.deep.equal([{ Id: 1, Email: 'a@x', Name: 'b' }]);
  });
});
