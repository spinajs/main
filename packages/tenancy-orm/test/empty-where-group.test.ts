import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IWhereBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice, Memo } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** A where callback whose conditions all depend on input that was not given. */
function nothing(this: IWhereBuilder<unknown>) {
  /* adds no condition */
}

const SEED = ['t1', 't2'].flatMap((tenant) => ['open', 'paid', 'void'].map((status) => ({ tenant_id: tenant, code: `${tenant}-${status}`, status, carrier_id: 1 })));

describe('a write in row mode whose where group adds no condition', function () {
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

  it('refuses a delete in tenant t1 and leaves the rows of both tenants', async () => {
    await expect(inTenant('t1', () => Invoice.destroy().where(nothing))).to.be.rejectedWith(InvalidArgument, 'delete of invoice: its where groups added no condition');
    expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
  });

  it('refuses an update and a soft delete in tenant t1', async () => {
    await expect(inTenant('t1', () => Invoice.update({ status: 'X' }).where(nothing))).to.be.rejectedWith(InvalidArgument, 'update of invoice: its where groups added no condition');
    await everywhere(() => Memo.insert({ tenant_id: 't1', title: 'kept' }));
    await expect(inTenant('t1', () => Memo.destroy().where(nothing))).to.be.rejectedWith(InvalidArgument, 'update of memo: its where groups added no condition');
    expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
    expect((await everywhere(async () => await Memo.query())).map((m) => m.title)).to.deep.equal(['kept']);
  });

  it('refuses a delete with an empty group ORed inside whereNot(), across all tenants and in t1', async () => {
    const widening = () =>
      Invoice.destroy().whereNot(function () {
        this.where('status', 'open').orWhere(nothing);
      });
    await expect(everywhere(widening)).to.be.rejectedWith(InvalidArgument, 'delete of invoice: a where group inside whereNot() added no condition');
    await expect(inTenant('t1', widening)).to.be.rejectedWith(InvalidArgument, 'delete of invoice: a where group inside whereNot() added no condition');
    expect(await invoices()).to.deep.equal(SEED.map((r) => `${r.code}:${r.status}`).sort());
  });

  it('updates in tenant t1 only the rows a condition names when an empty group sits beside it', async () => {
    await inTenant('t1', () => Invoice.update({ status: 'X' }).where('status', 'open').where(nothing));
    expect(await invoices()).to.deep.equal(['t1-open:X', 't1-paid:paid', 't1-void:void', 't2-open:open', 't2-paid:paid', 't2-void:void']);
  });

  it('deletes in tenant t1 only the rows of a group that adds a condition', async () => {
    await inTenant('t1', () =>
      Invoice.destroy().where(function () {
        this.where('status', 'open').orWhere('status', 'void');
      }),
    );
    expect(await invoices()).to.deep.equal(['t1-paid:paid', 't2-open:open', 't2-paid:paid', 't2-void:void']);
  });
});
