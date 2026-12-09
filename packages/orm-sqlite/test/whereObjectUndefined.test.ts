import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const expect = chai.expect;

// Not `Row`: the package glob runs in one process, and DI keeps only the first model class registered under a name.
@Connection('sqlite')
@Model('wou_order')
class WouOrder extends ModelBase<WouOrder> {
  @Primary()
  public Id: number;

  public OwnerId: number;

  public Kind: string;
}

async function rejection(run: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (e) {
    return e;
  }
  return undefined;
}

async function ids(): Promise<number[]> {
  return (await WouOrder.all()).map((r) => r.Id).sort();
}

describe('sqlite: where() with an object whose every key is undefined', function () {
  this.timeout(20000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await db()
      .Connections.get('sqlite')!
      .schema()
      .createTable('wou_order', (table) => {
        table.int('Id').primaryKey();
        table.int('OwnerId');
        table.string('Kind', 16);
      });
    await db().reloadTableInfo();

    await WouOrder.insert({ Id: 1, OwnerId: 1, Kind: 'x' });
    await WouOrder.insert({ Id: 2, OwnerId: 2, Kind: 'x' });
    await WouOrder.insert({ Id: 3, OwnerId: 2, Kind: 'y' });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('a delete narrowed by where({ OwnerId: user?.Id }) without a user throws and deletes nothing, not every row of the kind', async () => {
    const user: { Id: number } | undefined = undefined as { Id: number } | undefined;
    expect(await ids()).to.deep.eq([1, 2, 3]);

    const error = await rejection(async () => await WouOrder.destroy().where('Kind', 'x').where({ OwnerId: user?.Id }));

    expect(error).to.be.instanceOf(InvalidArgument);
    expect(await ids()).to.deep.eq([1, 2, 3]);
  });

  it('an update narrowed the same way throws and changes nothing', async () => {
    const error = await rejection(async () => await WouOrder.update({ Kind: 'z' }).where('Kind', 'x').where({ OwnerId: undefined }));

    expect(error).to.be.instanceOf(InvalidArgument);
    expect((await WouOrder.all()).map((r) => r.Kind).sort()).to.deep.eq(['x', 'x', 'y']);
  });

  it('a select throws instead of listing every row', async () => {
    expect(await rejection(async () => await WouOrder.query().where({ OwnerId: undefined }))).to.be.instanceOf(InvalidArgument);
  });

  it('an optional filter with one value still narrows the query', async () => {
    expect((await WouOrder.query().where({ OwnerId: undefined, Kind: 'x' })).map((r) => r.Id).sort()).to.deep.eq([1, 2]);
    expect((await WouOrder.query().where({ OwnerId: 2, Kind: undefined })).map((r) => r.Id).sort()).to.deep.eq([2, 3]);
  });
});
