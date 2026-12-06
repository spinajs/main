import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IWhereBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice, InvoiceLine } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** A where callback whose conditions all depend on input that was not given. */
function nothing(this: IWhereBuilder<unknown>) {
  /* adds no condition */
}

const SEED = ['t1', 't2'].flatMap((tenant) => ['open', 'paid', 'void'].map((status) => ({ tenant_id: tenant, code: `${tenant}-${status}`, status, carrier_id: 1 })));
const refused = 'a sub-select of its where clause has where groups that added no condition';
const ids = () => Invoice.query().select('Id');

const SHAPES: Record<string, () => PromiseLike<unknown>> = {
  'whereIn() with the sub-select': () => Invoice.destroy().whereIn('Id', ids().where(nothing)),
  'whereExist() with the sub-select': () => Invoice.destroy().whereExist(InvoiceLine.query().where(nothing)),
  'the sub-select inside a group': () =>
    Invoice.destroy().where(function () {
      this.whereIn('Id', ids().where(nothing));
    }),
  'the sub-select two levels deep': () => Invoice.destroy().whereIn('Id', ids().whereIn('Id', ids().where(nothing))),
  'an update with the sub-select': () => Invoice.update({ status: 'X' }).whereIn('Id', ids().where(nothing)),
  'whereNotIn() with an empty group ORed in the sub-select': () => Invoice.destroy().whereNotIn('Id', ids().where('status', 'open').orWhere(nothing)),
  'whereIn() under whereNot() with an empty group ORed in the sub-select': () =>
    Invoice.destroy().whereNot(function () {
      this.whereIn('Id', ids().where('status', 'open').orWhere(nothing));
    }),
  "the sub-select's own whereNot() with an empty group ORed in it": () =>
    Invoice.destroy().whereIn(
      'Id',
      ids().whereNot(function () {
        this.where('status', 'open').orWhere(nothing);
      }),
    ),
};

describe('a write in row mode narrowed by a sub-select whose where groups add no condition', function () {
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
      await InvoiceLine.destroy().where('Id', '>', 0);
      await Invoice.destroy().where('Id', '>', 0);
      await Invoice.insert(SEED);
      const open = (await Invoice.query().where('code', 't1-open'))[0];
      await InvoiceLine.insert({ tenant_id: 't1', invoice_id: open.Id, sku: 'A' });
    });
  });

  const invoices = () => everywhere(async () => (await Invoice.query()).map((r) => `${r.code}:${r.status}`).sort());

  for (const [name, write] of Object.entries(SHAPES)) {
    it(`refuses ${name} across all tenants and in t1, and no row of either tenant changes`, async () => {
      await expect(everywhere(write)).to.be.rejectedWith(InvalidArgument, refused);
      await expect(inTenant('t1', write)).to.be.rejectedWith(InvalidArgument, refused);
      expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
    });
  }

  it('runs a sub-select with no where at all in t1, on that tenant only', async () => {
    await inTenant('t1', () => Invoice.update({ status: 'X' }).whereIn('Id', ids()));
    expect(await invoices()).to.deep.equal(['t1-open:X', 't1-paid:X', 't1-void:X', 't2-open:open', 't2-paid:paid', 't2-void:void']);
  });
});
