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
    await sqlite().del().from('uow_order');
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

  it('leaves a select with a blank raw condition as it was: the condition is dropped', async () => {
    expect((await UowOrder.query().where(RawQuery.create(''))).map((o) => o.Total).sort()).to.deep.equal([1, 2, 3]);
  });
});
