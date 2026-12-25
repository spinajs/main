import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const PAST_SAFE = 9007199254740993n;

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

/** The stored values as SQLite holds them, before `sqlite3` reads an integer as a JS number. */
async function stored(): Promise<unknown> {
  return driver().executeOnDb('SELECT typeof(Big) AS type, CAST(Big AS TEXT) AS big, Txt AS txt FROM raw_bigint ORDER BY Id', [], QueryContext.Select);
}

describe('sqlite statements without a model bind a bigint', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('raw_bigint', (table) => {
        table.int('Id').primaryKey();
        table.bigint('Big');
        table.string('Txt');
      });
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('stores it exactly, in an integer and in a text column', async () => {
    await driver().insert().into('raw_bigint').values({ Id: 1, Big: 5n, Txt: 5_000_000_000n });
    await driver().insert().into('raw_bigint').values({ Id: 2, Big: PAST_SAFE, Txt: PAST_SAFE });

    expect(await stored()).to.deep.eq([
      { type: 'integer', big: '5', txt: '5000000000' },
      { type: 'integer', big: '9007199254740993', txt: '9007199254740993' },
    ]);
  });

  it('finds, updates and deletes by it', async () => {
    await driver().insert().into('raw_bigint').values({ Id: 1, Big: 5 });
    await driver().insert().into('raw_bigint').values({ Id: 2, Big: 6 });

    expect(await driver().select().from('raw_bigint').columns(['Id']).where('Big', 5n)).to.deep.eq([{ Id: 1 }]);
    expect(await driver().select().from('raw_bigint').columns(['Id']).whereIn('Big', [6n, 7n])).to.deep.eq([{ Id: 2 }]);
    expect(await driver().executeOnDb('SELECT Id FROM raw_bigint WHERE Big > ?', [5n], QueryContext.Select)).to.deep.eq([{ Id: 2 }]);

    await driver().update().in('raw_bigint').update({ Big: 8n }).where('Big', 5n);
    await driver().del().from('raw_bigint').where('Big', 6n);
    expect(await stored()).to.deep.eq([{ type: 'integer', big: '8', txt: null }]);
  });
});
