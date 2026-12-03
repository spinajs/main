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
});
