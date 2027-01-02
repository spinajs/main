import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NumberWrapper, Orm, QueryContext, SortOrder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

describe('sqlite sort through a wrapper', function () {
  this.timeout(60000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    await DI.resolve(Orm);
    await driver().executeOnDb('CREATE TABLE sw (Id INTEGER PRIMARY KEY, Value TEXT NULL)', [], QueryContext.Schema);
    await driver().executeOnDb("INSERT INTO sw (Id, Value) VALUES (1, '9'), (2, '10.5'), (3, '-2')", [], QueryContext.Insert);
  });

  after(() => {
    DI.clearCache();
  });

  it('orders through the wrapper, qualified by the table alias', () => {
    const out = driver().select().from('sw', 'n').order({ column: 'Value', order: SortOrder.DESC, wrapper: NumberWrapper, tableAlias: 'n' }).order('Id').toDB();
    expect(out.expression).to.match(/ ORDER BY CAST\(`n`\.`Value` AS DECIMAL\(38,10\)\) DESC, `Id` ASC$/);
  });

  it('sorts numbers stored as text by their value, also on a clone', async () => {
    const query = driver().select().from('sw').order({ column: 'Value', wrapper: NumberWrapper });
    const rows = await query.clone().asRaw<{ Id: number }[]>();
    expect(rows.map((r) => r.Id)).to.deep.eq([3, 1, 2]);
  });
});
