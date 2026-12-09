import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Json, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('json_out_doc')
class JsonOutDoc extends ModelBase {
  @Primary()
  public Id: number;

  @Json()
  public Data: unknown;
}

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

async function raw(id: number): Promise<unknown> {
  const row = (await driver().select().from('json_out_doc').where('Id', id).first()) as { Data: unknown };
  return row.Data;
}

describe('sqlite @Json dehydrate', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('json_out_doc', (table) => {
        table.int('Id').primaryKey();
        table.text('Data');
      });
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('dehydrate() and toJSON() emit the value, not JSON text', () => {
    const doc = new JsonOutDoc({ Id: 1, Data: { a: [1, 2] } });

    expect(doc.dehydrate().Data).to.deep.equal({ a: [1, 2] });
    expect((JSON.parse(JSON.stringify(doc)) as { Data: unknown }).Data).to.deep.equal({ a: [1, 2] });
  });

  it('a loaded row dehydrates to the value', async () => {
    await driver().insert().into('json_out_doc').values({ Id: 2, Data: '{"b":1}' });

    expect((await JsonOutDoc.where('Id', 2).first()).dehydrate().Data).to.deep.equal({ b: 1 });
  });

  it('a statement still writes JSON text', async () => {
    await new JsonOutDoc({ Id: 3, Data: { a: 1 } }).insert();

    expect(await raw(3)).to.equal('{"a":1}');
  });
});
