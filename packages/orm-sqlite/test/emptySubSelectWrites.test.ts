import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IWhereBuilder } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection, rows, UowOrder, UowOrderItem } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** A where callback whose conditions all depend on input that was not given. */
function nothing(this: IWhereBuilder<unknown>) {
  /* adds no condition */
}

const ids = () => UowOrder.query().select('Id');
const totals = async () => (await rows<{ Total: number }>('uow_order')).map((r) => r.Total).sort((a, b) => a - b);
const refused = 'a sub-select of its where clause has where groups that added no condition';

describe('a write narrowed by a sub-select whose where groups add no condition', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
  });

  beforeEach(async () => {
    await db().Connections.get('sqlite')!.del().from('uow_order_item').where(true);
    await db().Connections.get('sqlite')!.del().from('uow_order').where(true);
    await UowOrder.insert([new UowOrder({ Total: 1 }), new UowOrder({ Total: 2 }), new UowOrder({ Total: 3 })]);
    // only the order of Total 1 has an item
    const first = (await rows<{ Id: number; Total: number }>('uow_order')).find((o) => o.Total === 1);
    await UowOrderItem.insert([new UowOrderItem({ Sku: 'A', Qty: 1, order_id: first?.Id })]);
  });

  after(() => DI.clearCache());

  it('refuses whereIn() with such a sub-select, in a delete and an update, and changes no row', async () => {
    await expect(UowOrder.destroy().whereIn('Id', ids().where(nothing))).to.be.rejectedWith(InvalidArgument, `delete of uow_order: ${refused}`);
    await expect(UowOrder.update({ Total: 9 }).whereIn('Id', ids().where(nothing))).to.be.rejectedWith(InvalidArgument, `update of uow_order: ${refused}`);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses such a sub-select in whereExist(), inside a group, and two levels deep', async () => {
    await expect(UowOrder.destroy().whereExist(UowOrderItem.query().where(nothing))).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      UowOrder.destroy().where(function () {
        this.whereIn('Id', ids().where(nothing));
      }),
    ).to.be.rejectedWith(InvalidArgument, refused);
    await expect(UowOrder.destroy().whereIn('Id', ids().whereIn('Id', ids().where(nothing)))).to.be.rejectedWith(InvalidArgument, refused);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('refuses a negated sub-select with an empty group ORed in its where: NOT IN, under whereNot(), and its own whereNot()', async () => {
    // dropped, the empty branch narrows the sub-select, and NOT of a narrower sub-select reaches more rows
    await expect(UowOrder.destroy().whereNotIn('Id', ids().where('Total', 1).orWhere(nothing))).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      UowOrder.destroy().whereNot(function () {
        this.whereIn('Id', ids().where('Total', 1).orWhere(nothing));
      }),
    ).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      UowOrder.destroy().whereIn(
        'Id',
        ids().whereNot(function () {
          this.where('Total', 1).orWhere(nothing);
        }),
      ),
    ).to.be.rejectedWith(InvalidArgument, refused);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('runs a sub-select with no where at all: every row of its table', async () => {
    await UowOrder.update({ Total: 9 }).whereIn('Id', ids());
    expect(await totals()).to.deep.equal([9, 9, 9]);
  });

  it('runs a related whereExist() whose callback adds an empty group: the correlation narrows it', async () => {
    const capture = captureStatements();
    await UowOrder.destroy().whereExist('Items', function () {
      this.where(nothing);
    });
    capture.restore();

    expect(capture.statements.map((s) => s.expression)).to.deep.equal(['DELETE FROM `uow_order` WHERE EXISTS ( SELECT * FROM `uow_order_item` as `uow_order_item_exists` WHERE `uow_order_item_exists`.`order_id` = `uow_order`.`Id` )']);
    expect(await totals()).to.deep.equal([2, 3]);
  });

  it('leaves a select with such a sub-select as it was', async () => {
    expect((await UowOrder.query().whereIn('Id', ids().where(nothing))).map((o) => o.Total).sort()).to.deep.equal([1, 2, 3]);
  });
});
