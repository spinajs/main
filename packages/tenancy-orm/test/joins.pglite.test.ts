import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Orm } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired } from '@spinajs/tenancy';
import { bootPgliteApp } from './support/app.js';
import { seedJoins } from './support/joins.js';
import { Depot, Invoice, InvoiceLine } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const customerOf = (row: Invoice): [string, string | null] => [row.code, row.Customer.Value?.name ?? null];
const withCustomer = () => Invoice.query().populate('Customer').orderBy('code');

describe('TenantJoinMiddleware, joins of tenant tables on PGlite', function () {
  this.timeout(60_000);

  let app: TestApp;

  before(async () => {
    app = await bootPgliteApp();
    const driver = (await app.resolve(Orm)).Connections.get('default');
    if (!driver) throw new Error('no default connection');
    await seedJoins(driver);
  });

  after(async () => {
    await app?.dispose();
  });

  it("joins only the tenant's row of a tenant model; the all-tenants scope adds nothing", async () => {
    expect((await inTenant('t1', withCustomer)).map(customerOf)).to.deep.eq([
      ['A-1', 'acme'],
      ['A-2', null],
    ]);
    expect((await everywhere(withCustomer)).map(customerOf)).to.deep.eq([
      ['A-1', 'acme'],
      ['A-2', 'globex'],
      ['B-1', 'globex'],
    ]);
  });

  it("keeps an orWhere of the populate callback from matching another tenant's row", async () => {
    const pick = () =>
      Invoice.query().populate('Customer', function () {
        this.where('name', 'none').orWhere('name', 'globex');
      });

    expect(await inTenant('t1', pick)).to.deep.eq([]);
    expect((await inTenant('t2', pick)).map((row) => row.code)).to.deep.eq(['B-1']);
  });

  it('confines every join of a chain of three tenant models', async () => {
    const lines = await inTenant('t1', () => InvoiceLine.query().populate('Invoice.Customer').orderBy('sku'));

    expect(lines.map((line) => [line.sku, line.Invoice.Value?.code ?? null, line.Invoice.Value?.Customer.Value?.name ?? null])).to.deep.eq([
      ['L-a', 'A-1', 'acme'],
      ['L-x', null, null],
    ]);
  });

  it('confines a tenant model joined from a shared model, at depth one and two', async () => {
    const depots = await inTenant('t1', () => Depot.query().populate('Invoice').orderBy('name'));
    expect(depots.map((d) => [d.name, d.Invoice.Value?.code ?? null])).to.deep.eq([
      ['d0', null],
      ['d1', 'A-1'],
      ['d2', null],
      ['d3', null],
    ]);
    const [d3] = await inTenant('t2', () => Depot.where('name', 'd3').populate('Parent.Invoice'));
    expect(d3.Parent.Value?.Invoice.Value?.code).to.eq('B-1');
    const [d3mine] = await inTenant('t1', () => Depot.where('name', 'd3').populate('Parent.Invoice'));
    expect([d3mine.Parent.Value?.name ?? null, d3mine.Parent.Value?.Invoice.Value?.code ?? null]).to.deep.eq(['d2', null]);
  });

  it('applies the condition to a stream read from a cursor', async () => {
    const rows = async (): Promise<string[]> => {
      const out: string[] = [];
      for await (const row of Invoice.query().populate('Customer').order('Id').stream({ batchSize: 1 })) {
        out.push(`${row.code}:${row.Customer.Value?.name ?? '-'}`);
      }
      return out;
    };

    expect(await inTenant('t1', rows)).to.deep.eq(['A-1:acme', 'A-2:-']);
  });

  it('refuses a stream read from a cursor with no tenant scope', async () => {
    const names = async (): Promise<string[]> => {
      const out: string[] = [];
      for await (const depot of Depot.query().populate('Invoice').order('Id').stream({ batchSize: 1 })) out.push(depot.name);
      return out;
    };

    await expect(names()).to.be.rejectedWith(TenantRequired, 'the join of tenant table invoice');
  });

  it('confines a join the caller wrote', async () => {
    const names = async (): Promise<string[]> => (await Depot.select().orderBy('name').innerJoin('Invoice')).map((depot) => depot.name);

    expect(await inTenant('t1', names)).to.deep.eq(['d1']);
    expect(await everywhere(names)).to.deep.eq(['d1', 'd2']);
  });
});
