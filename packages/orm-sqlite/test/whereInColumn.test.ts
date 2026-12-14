import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Orm, Primary, Wrapper } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const expect = chai.expect;

// Not `Row`: the package glob runs in one process, and DI keeps only the first model class registered under a name.
@Connection('sqlite')
@Model('wic_row')
class WicRow extends ModelBase<WicRow> {
  @Primary()
  public Id: number;

  public N: number;
}

async function rejection(run: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe('sqlite: whereIn on a column the model does not have is refused before the query', function () {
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
      .createTable('wic_row', (table) => {
        table.int('Id').primaryKey();
        table.int('N');
      });
    await db().reloadTableInfo();

    for (let n = 1; n <= 3; n++) {
      await WicRow.insert({ Id: n, N: n });
    }
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('whereIn(), whereNotIn(), the in operator and a list in where({ ... }) name the column instead of failing at the database', async () => {
    const runs = [
      () => WicRow.query().whereIn('Bogus' as never, [1]),
      () => WicRow.query().whereNotIn('Bogus' as never, [1]),
      () => WicRow.query().where('Bogus' as never, 'in', [1]),
      () => WicRow.query().where({ Bogus: [1] } as never),
      // nested groups: the builder there is a WhereBuilder, which has no table of its own
      () =>
        WicRow.query().where(function () {
          this.whereIn('Bogus' as never, [1]);
        }),
      () => WicRow.query().where('N', 1).orWhere({ Bogus: [1], N: 1 } as never),
    ];
    for (const run of runs) {
      const error = await rejection(async () => await run());

      expect(error).to.be.instanceOf(InvalidArgument);
      expect((error as Error).message).to.eq('column Bogus not exists in model WicRow');
    }
  });

  it('a delete narrowed by whereIn() on an unknown column throws and deletes nothing', async () => {
    const error = await rejection(async () => await WicRow.destroy().whereIn('Bogus' as never, [1]));

    expect(error).to.be.instanceOf(InvalidArgument);
    expect((await WicRow.all()).map((r) => r.Id).sort()).to.deep.eq([1, 2, 3]);
  });

  it('a reflected column, the key and a wrapped column still select as before', async () => {
    expect((await WicRow.query().whereIn('N', [1, 3])).map((r) => r.Id)).to.deep.eq([1, 3]);
    expect((await WicRow.query().whereNotIn('Id', [2])).map((r) => r.Id)).to.deep.eq([1, 3]);
    expect((await WicRow.query().whereIn(Wrapper.Text('N'), ['2'])).map((r) => r.Id)).to.deep.eq([2]);
  });
});
