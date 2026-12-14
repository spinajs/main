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
@Model('wnn_row')
class WnnRow extends ModelBase<WnnRow> {
  @Primary()
  public Id: number;

  public N: number | null;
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
  return (await WnnRow.all()).map((r) => r.Id).sort();
}

describe('sqlite: whereNotIn refuses a list holding null or undefined, which would match no row', function () {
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
      .createTable('wnn_row', (table) => {
        table.int('Id').primaryKey();
        table.int('N');
      });
    await db().reloadTableInfo();

    for (let n = 1; n <= 3; n++) {
      await WnnRow.insert({ Id: n, N: n });
    }
    await WnnRow.insert({ Id: 4, N: null });
  });

  afterEach(() => {
    DI.clearCache();
  });

  for (const missing of [null, undefined]) {
    it(`whereNotIn(column, [2, ${String(missing)}]) throws instead of returning no rows`, async () => {
      const error = await rejection(async () => await WnnRow.query().whereNotIn('N', [2, missing]));

      expect(error).to.be.instanceOf(InvalidArgument);
      expect((error as InvalidArgument).message).to.eq('whereNotIn() cannot exclude null or undefined; filter them out, or for NULL rows group it: where(function () { this.whereNotIn(column, list).orWhere(column, null); })');
    });

    it(`a delete narrowed by whereNotIn(column, [2, ${String(missing)}]) throws and deletes nothing`, async () => {
      const connection = db().Connections.get('sqlite')!;
      expect(await ids()).to.deep.eq([1, 2, 3, 4]);

      const error = await rejection(async () => await connection.del().from('wnn_row').whereNotIn('N', [2, missing]));

      expect(error).to.be.instanceOf(InvalidArgument);
      expect(await ids()).to.deep.eq([1, 2, 3, 4]);
    });
  }

  it('whereIn(column, [1, null]) still returns the matching row', async () => {
    expect((await WnnRow.query().whereIn('N', [1, null])).map((r) => r.Id)).to.deep.eq([1]);
  });

  it('the grouped form the refusal suggests keeps the NULL rows without widening the rest of the query', async () => {
    const all = await WnnRow.query().where(function () {
      this.whereNotIn('N', [2]).orWhere('N', null);
    });
    // ungrouped, `Id < 4 AND N NOT IN (2) OR N IS NULL` would return row 4 too
    const narrowed = await WnnRow.query()
      .where('Id', '<', 4)
      .where(function () {
        this.whereNotIn('N', [2]).orWhere('N', null);
      });

    expect(all.map((r) => r.Id).sort()).to.deep.eq([1, 3, 4]);
    expect(narrowed.map((r) => r.Id).sort()).to.deep.eq([1, 3]);
  });
});
