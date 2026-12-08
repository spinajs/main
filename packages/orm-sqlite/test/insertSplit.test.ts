import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, UniqueViolation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';
import sinon from 'sinon';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Connection('sqlite')
@Model('gap_split')
class GapSplit extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public Code: string;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ Id: i + 1, Name: `n${i}` }));

const range = (first: number, count: number) => Array.from({ length: count }, (_, i) => ({ Id: first + i, Name: `n${first + i - 1}` }));

const countBetween = (low: number, high: number) => driver().select().from('gap_split').where('Id', '>=', low).where('Id', '<=', high).selectCount();

const nameOf = async (id: number): Promise<string> => (await driver().select<Array<{ Name: string }>>().from('gap_split').where('Id', id))[0].Name;

describe('sqlite insert split by bound-parameter limit', function () {
  this.timeout(60000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('gap_split', (table) => {
        table.int('Id').primaryKey().autoIncrement();
        table.string('Name');
        table.string('Code');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it("declares SQLite's bound-parameter limit", () => {
    expect(driver().MaxBindings).to.eq(32766);
  });

  it('inserts 20 000 rows of two columns through several statements', async () => {
    const result = await driver().insert().into('gap_split').values(rows(20000));

    expect(result.RowsAffected).to.eq(20000);
    expect(await driver().select().from('gap_split').selectCount()).to.eq(20000);
  });

  it('rolls every statement back when the last one fails', async () => {
    const payload = rows(20000);
    payload[19999].Id = 1;

    await expect(driver().insert().into('gap_split').values(payload)).to.be.rejectedWith(UniqueViolation);
    expect(await driver().select().from('gap_split').selectCount()).to.eq(0);
  });

  it('backfills the keys of 20 000 models inserted through several statements', async () => {
    const models = Array.from({ length: 20000 }, (_, i) => new GapSplit({ Name: `n${i}`, Code: `c${i}` }));

    await GapSplit.insert(models);

    const ids = models.map((m) => m.Id);
    expect(new Set(ids).size).to.eq(20000);
    expect(ids.every((id, i) => i === 0 || id > ids[i - 1])).to.eq(true);
  });

  it('commits no row of an insert whose last statement failed inside the caller transaction', async () => {
    const payload = rows(20000);
    payload[19999].Id = 1;

    await driver()
      .transaction(async () => {
        await expect(driver().insert().into('gap_split').values(payload)).to.be.rejectedWith(UniqueViolation);
      })
      .catch(() => undefined);

    expect(await driver().select().from('gap_split').selectCount()).to.eq(0);
  });

  it('keeps the rows of one insert and none of the other when two run together inside the caller transaction', async () => {
    const kept = range(1, 20000);
    const failed = range(20001, 20000);
    failed[19999].Id = 100000;

    const outcomes = await driver().transaction(async () => {
      await driver().insert().into('gap_split').values({ Id: 100000, Name: 'caller' });
      return Promise.allSettled([driver().insert().into('gap_split').values(kept), driver().insert().into('gap_split').values(failed)]);
    });

    expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected']);
    expect((outcomes[1] as PromiseRejectedResult).reason).to.be.instanceOf(UniqueViolation);
    expect(await countBetween(1, 20000)).to.eq(20000);
    expect(await countBetween(20001, 40000)).to.eq(0);
    expect(await countBetween(100000, 100000)).to.eq(1);
  });

  it('sends no savepoint for an insert that fits one statement, and one for a split insert', async () => {
    const spy = sinon.spy(driver(), 'executeOnDb');

    try {
      await driver().transaction(async () => {
        await driver().insert().into('gap_split').values(rows(10));
        await driver().insert().into('gap_split').values(range(11, 20000));
      });
    } finally {
      spy.restore();
    }

    const savepoints = spy
      .getCalls()
      .map((call) => String(call.args[0]))
      .filter((stmt) => /^(SAVEPOINT|RELEASE|ROLLBACK TO)\b/.test(stmt))
      .map((stmt) => stmt.split(' ')[0]);
    expect(savepoints).to.deep.equal(['SAVEPOINT', 'RELEASE']);
    expect(await driver().select().from('gap_split').selectCount()).to.eq(20010);
  });

  it('backfills the keys of 20 000 models inserted through several statements inside the caller transaction', async () => {
    const models = Array.from({ length: 20000 }, (_, i) => new GapSplit({ Name: `n${i}`, Code: `c${i}` }));

    await driver().transaction(async () => {
      await GapSplit.insert(models);
    });

    const ids = models.map((m) => m.Id);
    expect(new Set(ids).size).to.eq(20000);
    expect(ids.every((id, i) => i === 0 || id > ids[i - 1])).to.eq(true);
  });

  it('applies orIgnore() and onDuplicate() to every statement of a split insert inside the caller transaction', async () => {
    await driver().insert().into('gap_split').values([{ Id: 5, Name: 'old' }, { Id: 19000, Name: 'old' }]);

    await driver().transaction(async () => {
      await driver().insert().into('gap_split').values(rows(20000)).orIgnore();
    });
    expect(await nameOf(5)).to.eq('old');
    expect(await nameOf(19000)).to.eq('old');
    expect(await driver().select().from('gap_split').selectCount()).to.eq(20000);

    await driver().transaction(async () => {
      await driver().insert().into('gap_split').values(rows(20000)).onDuplicate('Id').update(['Name']);
    });
    expect(await nameOf(5)).to.eq('n4');
    expect(await nameOf(19000)).to.eq('n18999');
    expect(await driver().select().from('gap_split').selectCount()).to.eq(20000);
  });
});
