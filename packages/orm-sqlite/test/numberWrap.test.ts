import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, QueryContext, Wrapper } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

async function ids(query: PromiseLike<unknown>): Promise<number[]> {
  return ((await query) as { Id: number }[]).map((r) => r.Id);
}

describe('sqlite Wrapper.Number', function () {
  this.timeout(60000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    await DI.resolve(Orm);
    await driver().executeOnDb('CREATE TABLE nw (Id INTEGER PRIMARY KEY, Value TEXT NULL)', [], QueryContext.Schema);
    await driver().executeOnDb("INSERT INTO nw (Id, Value) VALUES (1, '9'), (2, '10.5'), (3, 'abc'), (4, NULL)", [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('casts the column of the query alias', () => {
    const out = driver().select().from('nw', 'n').where(Wrapper.Number('Value'), '>', 9).toDB();
    expect(out.expression).to.contain('CAST(`n`.`Value` AS DECIMAL(38,10)) > ?');
    expect(out.bindings).to.deep.eq([9]);
  });

  it('compares numbers, not text', async () => {
    expect(await ids(driver().select().from('nw').where(Wrapper.Number('Value'), '>', 9).asRaw())).to.deep.eq([2]);
    expect(await ids(driver().select().from('nw').whereIn(Wrapper.Number('Value'), [9, 10.5]).orderBy('Id').asRaw())).to.deep.eq([1, 2]);
    expect(await ids(driver().select().from('nw').where(Wrapper.Number('Value'), 'between', [8, 10]).asRaw())).to.deep.eq([1]);
  });
});
