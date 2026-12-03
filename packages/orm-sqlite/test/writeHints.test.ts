import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { executeSql, sql } from '@spinajs/orm';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, registerUowConnection, UowClient, UowTag } from './uowFixture.js';

function sqlite(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not open');
  }

  return driver;
}

describe('OrmDriver.writtenTables', function () {
  this.timeout(10000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  it('is undefined outside a transaction', async () => {
    await UowTag.insert({ Name: 'red' });

    expect(sqlite().writtenTables()).to.eq(undefined);
  });

  it('lists each table the transaction wrote once, lower-cased, and no select', async () => {
    await sqlite().transaction(async (driver) => {
      expect(driver.writtenTables()).to.deep.equal([]);

      await UowTag.insert({ Name: 'red' });
      await UowTag.insert({ Name: 'blue' });
      await UowClient.query();

      expect(driver.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });

  // A statement beside an open savepoint records its table before it waits for its turn: a cut at the rollback would drop it.
  it('keeps the table of a rolled-back savepoint listed', async () => {
    await sqlite().transaction(async (driver) => {
      await UowTag.insert({ Name: 'red' });
      await driver
        .transaction(async () => {
          await UowClient.insert({ Name: 'gone' });
          throw new Error('undo');
        })
        .catch(() => undefined);

      expect(driver.writtenTables()).to.deep.equal(['uow_tag', 'uow_client']);

      await driver.transaction(async () => {
        await UowClient.insert({ Name: 'kept' });
      });

      expect(driver.writtenTables()).to.deep.equal(['uow_tag', 'uow_client']);
    });
  });

  it('says all after a write that names no table', async () => {
    await sqlite().transaction(async (driver) => {
      await executeSql(sql`UPDATE uow_tag SET Name = 'x'`, { connection: 'sqlite' });

      expect(driver.writtenTables()).to.eq('all');
    });
  });

  // A chunked insert inside the caller's transaction has no savepoint: a failing chunk leaves the earlier ones written.
  it('lists the table of a write that failed', async () => {
    await sqlite().insert().into('uow_tag').values({ Id: 1, Name: 'red' });

    await sqlite().transaction(async (driver) => {
      let failed = false;
      try {
        await driver.insert().into('uow_tag').values({ Id: 1, Name: 'again' });
      } catch {
        failed = true;
      }

      expect(failed).to.eq(true);
      expect(driver.writtenTables()).to.deep.equal(['uow_tag']);
    });
  });
});
