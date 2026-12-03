import { DI } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { Lazy } from '@spinajs/util';
import { bootUow, registerUowConnection, rows, UowOrder } from './uowFixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/** The deferred condition every case uses: only the row with Total 2 matches. */
const totalTwo = () =>
  Lazy.oF(function (this: { where(column: string, value: unknown): unknown }) {
    this.where('Total', 2);
  });

/** Two conditions joined by OR: Total 2 or Total 3. */
const totalTwoOrThree = () =>
  Lazy.oF(function (this: { where(column: string, value: unknown): { orWhere(column: string, value: unknown): unknown } }) {
    this.where('Total', 2).orWhere('Total', 3);
  });

const nothing = () =>
  Lazy.oF(function () {
    /* adds no condition */
  });

const totals = async () => (await rows<{ Total: number }>('uow_order')).map((r) => r.Total).sort((a, b) => a - b);

describe('a Lazy condition in an update or a delete', function () {
  this.timeout(10000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowOrder.insert([new UowOrder({ Total: 1 }), new UowOrder({ Total: 2 }), new UowOrder({ Total: 3 })]);
  });
  afterEach(() => DI.clearCache());

  it('filters a select the same way', async () => {
    expect((await UowOrder.where(totalTwo())).map((o) => o.Total)).to.deep.equal([2]);
  });

  it('updates only the rows a top-level Lazy selects', async () => {
    await UowOrder.update({ Total: 20 }).where(totalTwo());
    expect(await totals()).to.deep.equal([1, 3, 20]);
  });

  it('updates only the rows a Lazy inside a group selects', async () => {
    await UowOrder.update({ Total: 20 }).where(function () {
      this.where(totalTwo());
    });
    expect(await totals()).to.deep.equal([1, 3, 20]);
  });

  it('deletes only the rows a top-level Lazy selects', async () => {
    await UowOrder.destroy().where(totalTwo());
    expect(await totals()).to.deep.equal([1, 3]);
  });

  it('deletes only the rows a Lazy inside a group selects', async () => {
    await UowOrder.destroy().where(function () {
      this.where(totalTwo());
    });
    expect(await totals()).to.deep.equal([1, 3]);
  });

  it('deletes the rows of every condition the callback adds, with its OR bracketed', async () => {
    // without the bracket `Total < 3 AND Total = 2 OR Total = 3` would delete Total 3 as well
    await UowOrder.destroy().where('Total', '<', 3).where(totalTwoOrThree());
    expect(await totals()).to.deep.equal([1, 3]);
  });

  it('updates by a callback with two conditions joined by OR', async () => {
    // both conditions of the callback count: Total 2 and Total 3 change
    await UowOrder.update({ Total: 20 }).where('Total', '>', 1).where(totalTwoOrThree());
    expect(await totals()).to.deep.equal([1, 20, 20]);
  });

  it('refuses a delete and an update whose Lazy adds no condition, and changes no row', async () => {
    await expect(UowOrder.destroy().where(nothing())).to.be.rejectedWith('a Lazy where callback of an update or a delete added no condition');
    await expect(UowOrder.update({ Total: 20 }).where('Total', 1).where(nothing())).to.be.rejectedWith('a Lazy where callback of an update or a delete added no condition');
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('deletes only the rows of a Lazy written before an orWhere', async () => {
    await UowOrder.destroy().where('Total', 1).where(totalTwo()).orWhere('Total', 3);
    expect(await totals()).to.deep.equal([1, 2]);
  });
});
