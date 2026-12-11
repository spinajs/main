import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired } from '@spinajs/tenancy';
import { bootApp } from './support/app.js';
import { seedJoins } from './support/joins.js';
import { Carrier, Depot, Invoice, InvoiceLine } from './support/models.js';
import { inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('static Model.populate(relation, owner) of a to-one relation', function () {
  this.timeout(30_000);

  let app: TestApp;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    const driver: OrmDriver = connection;
    await seedJoins(driver);
    await Carrier.insert({ name: 'ups' });
    const [ups] = await Carrier.query();
    await inTenant('t2', () => Invoice.update({ carrier_id: ups.Id }).where('code', 'B-1'));
  });

  after(async () => {
    await app?.dispose();
  });

  it('reads a tenant target of a shared owner inside the target tenant only', async () => {
    const [d2] = await Depot.where('name', 'd2');
    const codes = async (): Promise<string[]> => (await Depot.populate<typeof Invoice>('Invoice', d2.Id)).map((row) => row.code);

    expect(await inTenant('t1', codes)).to.deep.eq([]);
    expect(await inTenant('t2', codes)).to.deep.eq(['B-1']);
  });

  it('reads a tenant target of a tenant owner inside the tenant only', async () => {
    const [la] = await inTenant('t1', () => InvoiceLine.where('sku', 'L-a'));
    const [lx] = await inTenant('t1', () => InvoiceLine.where('sku', 'L-x'));
    const codes = async (line: number): Promise<string[]> => (await InvoiceLine.populate<typeof Invoice>('Invoice', line)).map((row) => row.code);

    expect(await inTenant('t1', () => codes(la.Id))).to.deep.eq(['A-1']);
    // L-x of t1 points at B-1 of t2.
    expect(await inTenant('t1', () => codes(lx.Id))).to.deep.eq([]);
  });

  it("does not read the shared target another tenant's owner points at", async () => {
    const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    const names = async (): Promise<string[]> => (await Invoice.populate<typeof Carrier>('Carrier', b1.Id)).map((row) => row.name);

    expect(await inTenant('t1', names)).to.deep.eq([]);
    expect(await inTenant('t2', names)).to.deep.eq(['ups']);
  });

  it('needs a scope for a tenant target', async () => {
    const [d2] = await Depot.where('name', 'd2');

    await expect(Promise.resolve(Depot.populate<typeof Invoice>('Invoice', d2.Id))).to.be.rejectedWith(TenantRequired, 'select on tenant table invoice of Invoice needs a tenant scope');
  });
});
