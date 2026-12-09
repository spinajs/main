import { DI } from '@spinajs/di';
import type { IInsertResult, OrmDriver } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

function sqlite(): OrmDriver {
  return db().Connections.get('sqlite')!;
}

async function insert(rows: Array<Record<string, unknown>>): Promise<IInsertResult> {
  return (await sqlite().insert().into('uow_client').values(rows).orIgnore()) as IInsertResult;
}

describe('sqlite: the id an OR IGNORE insert reports', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    // The connection's last insert before the ignored one: rowid 7 of another table.
    for (let i = 0; i < 7; i++) {
      await UowOrder.insert({ Total: i, client_id: 1 });
    }
  });

  afterEach(() => DI.clearCache());

  it('reports no id for an insert that wrote nothing, not the id of the insert before it', async () => {
    const result = await insert([{ Id: 1, Name: 'dup' }]);

    expect(result.RowsAffected).to.equal(0);
    expect(result.LastInsertId).to.equal(0);
  });

  it('reports the id of the row an OR IGNORE insert wrote', async () => {
    const result = await insert([{ Name: 'globex' }]);

    expect(result.RowsAffected).to.equal(1);
    expect(result.LastInsertId).to.equal(2);
  });

  it('reports the last row a multi-row insert wrote, whichever rows it skipped, and no id when it skipped them all', async () => {
    const skippedLast = await insert([{ Id: null, Name: 'b' }, { Id: 1, Name: 'dup' }]);
    expect(skippedLast.RowsAffected).to.equal(1);
    expect(skippedLast.LastInsertId).to.equal(2);

    const skippedFirst = await insert([{ Id: 1, Name: 'dup' }, { Id: null, Name: 'c' }]);
    expect(skippedFirst.RowsAffected).to.equal(1);
    expect(skippedFirst.LastInsertId).to.equal(3);

    const skippedAll = await insert([
      { Id: 1, Name: 'dup' },
      { Id: 2, Name: 'dup' },
    ]);
    expect(skippedAll.RowsAffected).to.equal(0);
    expect(skippedAll.LastInsertId).to.equal(0);
  });

  it('reports the last row of a multi-row insert that wrote several rows', async () => {
    const result = await insert([{ Name: 'b' }, { Name: 'c' }]);

    expect(result.RowsAffected).to.equal(2);
    expect(result.LastInsertId).to.equal(3);
  });

  it('reports no id for an insert that a RAISE(IGNORE) trigger skipped', async () => {
    await sqlite().schema().raw("CREATE TRIGGER uow_client_skip BEFORE INSERT ON uow_client WHEN NEW.Name = 'skip' BEGIN SELECT RAISE(IGNORE); END");
    const result = (await sqlite().insert().into('uow_client').values({ Name: 'skip' })) as IInsertResult;

    expect(result.RowsAffected).to.equal(0);
    expect(result.LastInsertId).to.equal(0);
  });
});
