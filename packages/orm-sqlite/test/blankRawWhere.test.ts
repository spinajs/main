import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { RawQuery } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, rows, UowOrder } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const sqlite = (): OrmDriver => db().Connections.get('sqlite')!;
const totals = async () => (await rows<{ Total: number }>('uow_order')).map((r) => r.Total).sort((a, b) => a - b);
const refused = 'an empty raw condition';

describe('a blank raw where condition', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
  });

  beforeEach(async () => {
    await sqlite().del().from('uow_order').where(true);
    await UowOrder.insert([new UowOrder({ Total: 1 }), new UowOrder({ Total: 2 }), new UowOrder({ Total: 3 })]);
  });

  after(() => DI.clearCache());

  it('is refused in a model delete and deletes no row', async () => {
    expect(() => UowOrder.destroy().where(RawQuery.create(''))).to.throw(InvalidArgument, refused);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });

  it('is refused in a delete without a model, alone in a group, with whitespace only, and through orWhere', () => {
    expect(() => sqlite().del().from('uow_order').where(RawQuery.create(''))).to.throw(InvalidArgument, refused);
    expect(() =>
      UowOrder.destroy().where(function () {
        this.where(RawQuery.create(''));
      }),
    ).to.throw(InvalidArgument, refused);
    expect(() => UowOrder.destroy().where(RawQuery.create('  \n '))).to.throw(InvalidArgument, refused);
    expect(() => UowOrder.destroy().where('Total', 1).orWhere(RawQuery.create(''))).to.throw(InvalidArgument, refused);
  });

  it('is refused in an update, with and without a model', () => {
    expect(() => UowOrder.update({ Total: 9 }).where(RawQuery.create(''))).to.throw(InvalidArgument, refused);
    expect(() => sqlite().update().in('uow_order').update({ Total: 9 }).where(RawQuery.create(''))).to.throw(InvalidArgument, refused);
  });

  it('keeps a raw condition with text, in a delete and an update', async () => {
    await UowOrder.destroy().where(RawQuery.create('Total = ?', [1]));
    await UowOrder.update({ Total: 20 }).where(RawQuery.create('Total = ?', [2]));
    expect(await totals()).to.deep.equal([3, 20]);
  });

  it('is refused in a select too', () => {
    expect(() => UowOrder.query().where(RawQuery.create(''))).to.throw(InvalidArgument, refused);
    expect(() => UowOrder.query().where('Total', 1).where(RawQuery.create(' '))).to.throw(InvalidArgument, refused);
  });

  it('is refused in a sub-select that narrows a delete, and deletes no row', async () => {
    await expect(attempt(() => UowOrder.destroy().whereIn('Id', UowOrder.query().select('Id').where(RawQuery.create(''))))).to.be.rejectedWith(InvalidArgument, refused);
    await expect(
      attempt(() =>
        UowOrder.destroy().whereExist('Items', function () {
          this.where(RawQuery.create(''));
        }),
      ),
    ).to.be.rejectedWith(InvalidArgument, refused);
    expect(await totals()).to.deep.equal([1, 2, 3]);
  });
});

/** Runs `build` and awaits what it builds, so a refusal while building and one while running both reject. */
async function attempt(build: () => PromiseLike<unknown>): Promise<unknown> {
  return await build();
}
