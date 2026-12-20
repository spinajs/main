/* eslint-disable @typescript-eslint/no-explicit-any */
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { IInsertResult, InsertBehaviour } from '@spinajs/orm';

import './migrations/PgTypesMigration_2026_10_15_00_02_00.js';
import { IPgSuite, openSuite } from './harness.js';
import { PgAccount, PgSetting } from './models/types.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

describe('postgres integration - upserts', function () {
  let suite: IPgSuite;

  const accounts = () => suite.raw<{ Email: string; Name: string }[]>('SELECT "Email", "Name" FROM "pg_account" ORDER BY "Email"');

  before(async function () {
    suite = await openSuite(this, { name: 'upsert' });
  });

  beforeEach(async () => {
    await suite.reset('pg_account', 'pg_setting');
  });

  after(async () => {
    await suite?.close();
  });

  it('upserts on an explicit conflict column and returns the row', async () => {
    await suite.driver.insert().into('pg_account').values({ Email: 'a@x.io', Name: 'A' }).onDuplicate('Email').update(['Name']);
    const second: IInsertResult = await suite.driver.insert().into('pg_account').values({ Email: 'a@x.io', Name: 'A2' }).onDuplicate('Email').update(['Name']);

    expect(second.Returning.map((r: { Name: string }) => r.Name)).to.deep.equal(['A2']);
    expect(await accounts()).to.deep.equal([{ Email: 'a@x.io', Name: 'A2' }]);
  });

  it('applies each row its own values in a multi-row upsert', async () => {
    const rows = [
      { Email: 'a@x.io', Name: '1' },
      { Email: 'b@x.io', Name: '2' },
    ];
    await suite.driver.insert().into('pg_account').values(rows).onDuplicate('Email').update(['Name']);
    await suite.driver
      .insert()
      .into('pg_account')
      .values(rows.map((r) => ({ ...r, Name: `${r.Name}!` })))
      .onDuplicate('Email')
      .update(['Name']);

    expect((await accounts()).map((r) => r.Name)).to.deep.equal(['1!', '2!']);
  });

  it('skips a conflicting row with insert-or-ignore', async () => {
    await suite.driver.insert().into('pg_account').values({ Email: 'a@x.io', Name: 'A' });
    const result = (await suite.driver.insert().into('pg_account').values({ Email: 'a@x.io', Name: 'B' }).orIgnore()) as IInsertResult;

    expect(result.RowsAffected).to.equal(0);
    expect(await accounts()).to.deep.equal([{ Email: 'a@x.io', Name: 'A' }]);
  });

  it('upserts a model with an assigned key', async () => {
    await new PgSetting({ Name: 'k', Value: '1' }).insert(InsertBehaviour.InsertOrUpdate);
    await new PgSetting({ Name: 'k', Value: '2' }).insert(InsertBehaviour.InsertOrUpdate);

    expect((await PgSetting.all()).map((s) => [s.Name, s.Value])).to.deep.equal([['k', '2']]);
  });

  it('a static upsert of a row with a key and a unique value updates the row that holds the value', async () => {
    await PgAccount.insert({ Email: 'm@x.io', Name: 'M' });
    await PgAccount.insert({ Id: 9, Email: 'm@x.io', Name: 'M2' }, InsertBehaviour.InsertOrUpdate);

    expect(await suite.raw('SELECT "Id", "Email", "Name" FROM "pg_account"')).to.deep.equal([{ Id: 1, Email: 'm@x.io', Name: 'M2' }]);
  });

  it('upserts a model by its unique business key and learns the row key', async () => {
    const first = new PgAccount({ Email: 'm@x.io', Name: 'M' });
    await first.insert(InsertBehaviour.InsertOrUpdate);
    const second = new PgAccount({ Email: 'm@x.io', Name: 'M2' });
    await second.insert(InsertBehaviour.InsertOrUpdate);

    expect(first.Id).to.equal(1);
    expect(second.Id).to.equal(1);
    expect(await accounts()).to.deep.equal([{ Email: 'm@x.io', Name: 'M2' }]);
  });

  it('upserts through the static insert on the unique column when the key is generated', async () => {
    await PgAccount.insert({ Email: 'u@x.io', Name: 'U' }, InsertBehaviour.InsertOrUpdate);
    await PgAccount.insert({ Email: 'u@x.io', Name: 'U2' }, InsertBehaviour.InsertOrUpdate);

    expect(await accounts()).to.deep.equal([{ Email: 'u@x.io', Name: 'U2' }]);
  });

  it('ignores a duplicate model with InsertOrIgnore', async () => {
    await new PgAccount({ Email: 'i@x.io', Name: 'I' }).insert(InsertBehaviour.InsertOrIgnore);
    await new PgAccount({ Email: 'i@x.io', Name: 'I2' }).insert(InsertBehaviour.InsertOrIgnore);

    expect(await accounts()).to.deep.equal([{ Email: 'i@x.io', Name: 'I' }]);
  });

  describe('whenSame', () => {
    const lines = () => suite.raw<{ Id: number; sku: string; owner: string }[]>('SELECT "Id", "sku", "owner" FROM "tl02b9_line" ORDER BY "Id"');
    const upsert = (values: Array<{ Id: number; sku: string; owner: string }>) => suite.driver.insert().into('tl02b9_line').values(values).onDuplicate('Id').update(['sku', 'owner']).whenSame('owner');

    before(async () => {
      await suite.raw('CREATE TABLE "tl02b9_line" ("Id" INT PRIMARY KEY, "sku" TEXT NOT NULL, "owner" TEXT NOT NULL)');
    });

    beforeEach(async () => {
      await suite.raw(`DELETE FROM "tl02b9_line"`);
      await suite.raw(`INSERT INTO "tl02b9_line" VALUES (1, 'x', 'a'), (2, 'y', 'b')`);
    });

    it('leaves a row of another owner as it is, still returns it, and updates a row of the same owner', async () => {
      const other: IInsertResult = await upsert([{ Id: 2, sku: 'taken', owner: 'a' }]);
      await upsert([{ Id: 1, sku: 'mine', owner: 'a' }]);

      expect(other.Returning).to.deep.equal([{ Id: 2, sku: 'y', owner: 'b' }]);
      expect(await lines()).to.deep.equal([
        { Id: 1, sku: 'mine', owner: 'a' },
        { Id: 2, sku: 'y', owner: 'b' },
      ]);
    });

    it('judges each row of one statement on its own', async () => {
      await upsert([
        { Id: 1, sku: 'one', owner: 'b' },
        { Id: 2, sku: 'two', owner: 'b' },
      ]);

      expect(await lines()).to.deep.equal([
        { Id: 1, sku: 'x', owner: 'a' },
        { Id: 2, sku: 'two', owner: 'b' },
      ]);
    });
  });
});
