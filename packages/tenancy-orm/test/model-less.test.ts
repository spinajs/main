import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired } from '@spinajs/tenancy';
import { bootApp } from './support/app.js';
import { Invoice, Note } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const codes = (rows: readonly Row[]): string[] => rows.map((row) => String(row.code)).sort();
const summary = async (): Promise<string[]> => (await everywhere(() => Invoice.query())).map((row) => `${row.code}:${row.tenant_id}:${row.status}`).sort();

// t1 owns A-1 (open) and A-2 (paid), t2 owns B-1 (open) and B-2 (paid): every condition below matches a row of t2 too.
describe('TenantScopeMiddleware, statements without a model', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await Note.destroy().where('Id', '>', 0);
    });
    await driver.del().from('shared_log').where(true);
    await inTenant('t1', () => Invoice.insert([{ code: 'A-1', status: 'open' }, { code: 'A-2', status: 'paid' }]));
    await inTenant('t2', () => Invoice.insert([{ code: 'B-1', status: 'open' }, { code: 'B-2', status: 'paid' }]));
  });

  it("reads the tenant's rows only, and keeps the caller's OR and NOT inside the tenant", async () => {
    expect(codes(await inTenant('t1', () => driver.select<Row[]>().from('invoice').where('status', 'open')))).to.deep.eq(['A-1']);
    expect(codes(await inTenant('t1', () => driver.select<Row[]>().from('invoice').where('status', 'void').orWhere('code', 'B-1')))).to.deep.eq([]);
    expect(
      codes(
        await inTenant('t1', () =>
          driver.select<Row[]>().from('invoice').whereNot(function () {
            this.where('code', 'A-1');
          }),
        ),
      ),
    ).to.deep.eq(['A-2']);
    expect(codes(await inTenant('t2', () => driver.select<Row[]>().from('invoice')))).to.deep.eq(['B-1', 'B-2']);
  });

  it("answers a read by key as the write capture and orm-history make it: another tenant's key finds nothing", async () => {
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    const byKeys = () => driver.select<Row[]>().from('invoice').columns(['Id', 'code']).whereIn('Id', [a1.Id, b1.Id]);
    expect(codes(await inTenant('t1', byKeys))).to.deep.eq(['A-1']);
    expect(codes(await inTenant('t1', () => byKeys().orderBy('Id').take(10)))).to.deep.eq(['A-1']);
    expect(codes(await everywhere(byKeys))).to.deep.eq(['A-1', 'B-1']);
  });

  it("changes the tenant's rows only with an update and a delete", async () => {
    await inTenant('t1', () => driver.update().in('invoice').update({ status: 'void' }).where('status', 'open'));
    await inTenant('t2', () => driver.del().from('invoice').where('status', 'paid'));
    expect(await summary()).to.deep.eq(['A-1:t1:void', 'A-2:t1:paid', 'B-1:t2:open']);
  });

  it('keeps the update rules: a condition is needed, and the tenant column is never written', async () => {
    const unnamed = 'tenancy-orm: update of invoice has no where clause; add .where(true) to update every row of the tenant';
    const moved = 'tenancy-orm: update of invoice writes the tenant column tenant_id; a row never changes its tenant';
    await expect(inTenant('t1', () => driver.update().in('invoice').update({ status: 'void' }))).to.be.rejectedWith(InvalidOperation, unnamed);
    await expect(inTenant('t1', () => driver.update().in('invoice').update({ tenant_id: 't2' }).where('code', 'A-1'))).to.be.rejectedWith(InvalidOperation, moved);
    await expect(inTenant('t1', () => driver.update().in('invoice').update({ 'TENANT_ID ': 't2' }).where('code', 'A-1'))).to.be.rejectedWith(InvalidOperation, moved);
    await inTenant('t1', () => driver.update().in('invoice').update({ status: 'void' }).where(true));
    expect(await summary()).to.deep.eq(['A-1:t1:void', 'A-2:t1:void', 'B-1:t2:open', 'B-2:t2:paid']);
  });

  it("uses the tenant column of the table's own model, in any letter case of the table", async () => {
    await inTenant('t1', () => Note.insert({ body: 'mine' }));
    await inTenant('t2', () => Note.insert({ body: 'theirs' }));
    const rows = await inTenant('t1', () => driver.select<Row[]>().from('NOTE'));
    expect(rows.map((row) => `${String(row.body)}:${String(row.org)}`)).to.deep.eq(['mine:t1']);
  });

  it('confines a table named with its database, and refuses a spelling a database may take for a tenant table', async () => {
    expect(codes(await inTenant('t1', () => driver.select<Row[]>().database('main').from('invoice')))).to.deep.eq(['A-1', 'A-2']);
    for (const spelling of ['main.invoice', 'dbo.Invoice', '"invoice"', '[INVOICE]', '`invoice`', 'invoice ']) {
      await expect(inTenant('t1', () => driver.select().from(spelling)), spelling).to.be.rejectedWith(
        InvalidOperation,
        `tenancy-orm: select on ${spelling} names a table a database may take for tenant table invoice of Invoice; name it invoice, and its schema with .database()`,
      );
      await expect(inTenant('t1', () => driver.del().from(spelling).where(true)), spelling).to.be.rejectedWith(InvalidOperation, 'a database may take for tenant table invoice');
    }
    expect(await summary()).to.have.length(4);
  });

  it('refuses a tenant table whose model has no tenant column', async () => {
    await expect(inTenant('t1', () => driver.select().from('orphan'))).to.be.rejectedWith(InvalidOperation, 'tenancy-orm: table orphan of tenant model Orphan has no column tenant_id');
  });

  it('leaves a table no tenant model maps alone, whatever its columns are called', async () => {
    await driver.insert().into('shared_log').values([
      { tenant_id: 't1', line: 'one' },
      { tenant_id: 't2', line: 'two' },
    ]);
    const rows = await inTenant('t1', () => driver.select<Row[]>().from('shared_log'));
    expect(rows.map((row) => String(row.line)).sort()).to.deep.eq(['one', 'two']);
  });

  it('still needs a scope, and runs as written across tenants', async () => {
    await expect(Promise.resolve(driver.select().from('invoice'))).to.be.rejectedWith(TenantRequired, 'tenancy-orm: select on tenant table invoice of Invoice needs a tenant scope');
    expect(codes(await everywhere(() => driver.select<Row[]>().from('invoice')))).to.deep.eq(['A-1', 'A-2', 'B-1', 'B-2']);
  });

  it('refuses a truncate inside a tenant', async () => {
    await expect(inTenant('t1', () => driver.truncate('invoice'))).to.be.rejectedWith(
      NotSupported,
      "tenancy-orm: truncate on tenant table invoice of Invoice would empty the table for every tenant; delete the tenant's rows with a delete inside the tenant, or run it inside runAcrossTenants(reason)",
    );
    expect(await summary()).to.have.length(4);
  });
});
