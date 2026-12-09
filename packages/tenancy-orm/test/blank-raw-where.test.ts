import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { RawQuery } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const SEED = ['t1', 't2'].flatMap((tenant) => ['open', 'paid'].map((status) => ({ tenant_id: tenant, code: `${tenant}-${status}`, status, carrier_id: 1 })));

describe('a blank raw where condition in row mode', function () {
  this.timeout(60_000);
  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await Invoice.insert(SEED);
    });
  });

  const invoices = () => everywhere(async () => (await Invoice.query()).map((r) => `${r.code}:${r.status}`).sort());

  it('is refused in an update and a delete in tenant t1, and no row of either tenant changes', async () => {
    await expect(inTenant('t1', () => Invoice.update({ status: 'X' }).where(RawQuery.create('')))).to.be.rejectedWith(InvalidArgument, 'an empty raw condition');
    await expect(inTenant('t1', () => Invoice.destroy().where(RawQuery.create('')))).to.be.rejectedWith(InvalidArgument, 'an empty raw condition');
    expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
  });

  it('is refused in a sub-select that narrows a delete or an update, across all tenants and in t1', async () => {
    const refused = 'an empty raw condition';
    const del = async () => await Invoice.destroy().whereIn('Id', Invoice.query().select('Id').where(RawQuery.create('')));
    const upd = async () => await Invoice.update({ status: 'X' }).whereIn('Id', Invoice.query().select('Id').where(RawQuery.create('')));
    await expect(everywhere(del)).to.be.rejectedWith(InvalidArgument, refused);
    await expect(inTenant('t1', del)).to.be.rejectedWith(InvalidArgument, refused);
    await expect(inTenant('t1', upd)).to.be.rejectedWith(InvalidArgument, refused);
    expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
  });

  it('runs a raw condition with text in tenant t1 on that tenant only', async () => {
    await inTenant('t1', () => Invoice.update({ status: 'X' }).where(RawQuery.create('status = ?', ['open'])));
    expect(await invoices()).to.deep.equal(['t1-open:X', 't1-paid:paid', 't2-open:open', 't2-paid:paid']);
  });
});
