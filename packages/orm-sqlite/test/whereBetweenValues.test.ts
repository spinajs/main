import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

function rows() {
  return driver().select().select('N').from('between_values').orderBy('N');
}

describe('sqlite whereBetween() and whereNotBetween() with their value', function () {
  this.timeout(30000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('between_values', (table) => {
        table.int('N').primaryKey();
      });
    await driver()
      .insert()
      .into('between_values')
      .values([{ N: 0 }, { N: 1 }, { N: 2 }]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('refuses half a pair for whereNotBetween instead of returning the rows below the bound', async () => {
    let found: number[] | undefined;
    let error: unknown;
    try {
      found = (await rows().whereNotBetween('N', [1]).asRaw<{ N: number }[]>()).map((r) => r.N);
    } catch (err) {
      error = err;
    }

    expect(found, 'rows of whereNotBetween with half a pair').to.eq(undefined);
    expect(error).to.be.instanceOf(InvalidArgument);
  });

  it('returns the rows of a full pair as before', async () => {
    expect((await rows().whereBetween('N', [1, 2]).asRaw<{ N: number }[]>()).map((r) => r.N)).to.deep.eq([1, 2]);
    expect((await rows().whereNotBetween('N', [1, 2]).asRaw<{ N: number }[]>()).map((r) => r.N)).to.deep.eq([0]);
  });
});
