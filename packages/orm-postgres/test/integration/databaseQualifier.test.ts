import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { NotSupported } from '@spinajs/exceptions';
import { bootPostgres, PgTestDb, requirePostgres } from './support.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const OTHER = 'ox_pd_other';

async function names(query: PromiseLike<unknown>): Promise<string[]> {
  return ((await query) as { Name: string }[]).map((r) => r.Name).sort();
}

describe('postgres .database() names another schema (integration)', function () {
  this.timeout(120000);

  let pgdb: PgTestDb | undefined;

  before(async function () {
    await requirePostgres(this);
    pgdb = await bootPostgres('ox_pd');
    const d = pgdb.driver;
    // The same table in the search_path schema and in a second one, with different rows.
    await d.schema().raw(`CREATE SCHEMA "${OTHER}"`);
    await d.schema().raw(`CREATE TABLE "pd_item" ("Id" int PRIMARY KEY, "Name" text)`);
    await d.schema().raw(`CREATE TABLE "${OTHER}"."pd_item" ("Id" int PRIMARY KEY, "Name" text)`);
    await d.schema().raw(`INSERT INTO "pd_item" VALUES (1, 'public-1')`);
    await d.schema().raw(`INSERT INTO "${OTHER}"."pd_item" VALUES (1, 'other-1'), (2, 'other-2')`);
  });

  after(async () => {
    await pgdb?.dispose();
  });

  it('refuses a read, a write and a sub-select of another schema instead of reaching the search_path table', async () => {
    const d = pgdb!.driver;

    await expect(Promise.resolve(d.select().from('pd_item').database(OTHER).asRaw())).to.be.rejectedWith(NotSupported, `.database('${OTHER}')`);
    await expect(Promise.resolve(d.insert().into('pd_item').database(OTHER).values({ Id: 9, Name: 'written' }))).to.be.rejectedWith(NotSupported);
    await expect(Promise.resolve(d.update().in('pd_item').database(OTHER).update({ Name: 'changed' }).where('Id', 1))).to.be.rejectedWith(NotSupported);
    await expect(Promise.resolve(d.del().from('pd_item').database(OTHER).where('Id', 1))).to.be.rejectedWith(NotSupported);
    await expect(Promise.resolve(d.select().from('pd_item').whereIn('Id', d.select().from('pd_item').database(OTHER).columns(['Id'])).asRaw())).to.be.rejectedWith(NotSupported);

    // Nothing reached the search_path table, and the second schema is as it was.
    expect(await names(d.select().from('pd_item').asRaw())).to.deep.eq(['public-1']);
    const other = await d.schema().raw(`SELECT "Name" FROM "${OTHER}"."pd_item"`);
    expect(await names(Promise.resolve(other))).to.deep.eq(['other-1', 'other-2']);
  });

  it("reads the connection's own tables when .database() names the connection's own database", async () => {
    const d = pgdb!.driver;
    const own = d.Options.Database;
    const query = d.select().from('pd_item');
    if (own) query.database(own);

    expect(await names(query.asRaw())).to.deep.eq(['public-1']);
  });
});
