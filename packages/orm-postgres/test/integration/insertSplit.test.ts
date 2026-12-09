import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Connection, Model, ModelBase, Primary, UniqueViolation } from '@spinajs/orm';
import { bootPostgres, PgTestDb, requirePostgres } from './support.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Connection('pg')
@Model('pg_gap_split')
class PgGapSplit extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public Code: string;
}

const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ Id: i + 1, Name: `n${i}` }));
const range = (first: number, count: number) => Array.from({ length: count }, (_, i) => ({ Id: first + i, Name: `n${first + i - 1}` }));

describe('postgres insert split by bound-parameter limit (integration)', function () {
  this.timeout(120000);

  let pgdb: PgTestDb | undefined;

  before(async function () {
    await requirePostgres(this);
    pgdb = await bootPostgres('insert_split');
    await pgdb.driver.schema().createTable('pg_gap_split', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name');
      table.string('Code');
    });
    await pgdb.orm.reloadTableInfo();
  });

  beforeEach(async () => {
    await pgdb!.driver.truncate('pg_gap_split');
  });

  after(async () => {
    await pgdb?.dispose();
  });

  const countBetween = async (low: number, high: number) => Number(await pgdb!.driver.select().from('pg_gap_split').where('Id', '>=', low).where('Id', '<=', high).selectCount());

  it('inserts 40 000 rows of two columns through several statements', async () => {
    const result = await pgdb!.driver.insert().into('pg_gap_split').values(rows(40000));

    expect(result.RowsAffected).to.eq(40000);
    expect(Number(await pgdb!.driver.select().from('pg_gap_split').selectCount())).to.eq(40000);
  });

  it('rolls every statement back when the last one fails', async () => {
    const payload = rows(40000);
    payload[39999].Id = 1;

    await expect(pgdb!.driver.insert().into('pg_gap_split').values(payload)).to.be.rejectedWith(UniqueViolation);
    expect(Number(await pgdb!.driver.select().from('pg_gap_split').selectCount())).to.eq(0);
  });

  it('backfills the keys of 40 000 models inserted through several statements', async () => {
    const models = Array.from({ length: 40000 }, (_, i) => new PgGapSplit({ Name: `n${i}`, Code: `c${i}` }));

    await PgGapSplit.insert(models);

    expect(new Set(models.map((m) => Number(m.Id))).size).to.eq(40000);
  });

  it('keeps the caller work and none of the failed insert rows inside the caller transaction', async () => {
    const payload = rows(40000);
    payload[39999].Id = 1;

    await pgdb!.driver.transaction(async () => {
      await pgdb!.driver.insert().into('pg_gap_split').values({ Id: 100000, Name: 'before' });
      await expect(pgdb!.driver.insert().into('pg_gap_split').values(payload)).to.be.rejectedWith(UniqueViolation);
      await pgdb!.driver.insert().into('pg_gap_split').values({ Id: 100001, Name: 'after' });
    });

    expect(await countBetween(1, 40000)).to.eq(0);
    expect(await countBetween(100000, 100001)).to.eq(2);
  });

  it('keeps the rows of one insert and none of the other when two run together inside the caller transaction', async () => {
    const kept = range(1, 33000);
    const failed = range(33001, 33000);
    failed[32999].Id = 100000;

    const outcomes = await pgdb!.driver.transaction(async () => {
      await pgdb!.driver.insert().into('pg_gap_split').values({ Id: 100000, Name: 'caller' });
      return Promise.allSettled([pgdb!.driver.insert().into('pg_gap_split').values(kept), pgdb!.driver.insert().into('pg_gap_split').values(failed)]);
    });

    expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected']);
    expect((outcomes[1] as PromiseRejectedResult).reason).to.be.instanceOf(UniqueViolation);
    expect(await countBetween(1, 33000)).to.eq(33000);
    expect(await countBetween(33001, 66000)).to.eq(0);
    expect(await countBetween(100000, 100000)).to.eq(1);
  });
});
