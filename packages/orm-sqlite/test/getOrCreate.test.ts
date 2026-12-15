import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary, QueryContext } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('goc_country')
class GocCountry extends ModelBase {
  @Primary()
  public Code: string;

  public Name: string;
}

describe('getOrCreate() of a sqlite model with a text key', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await (db().Connections.get('sqlite') as SqliteOrmDriver).executeOnDb('CREATE TABLE goc_country (Code TEXT PRIMARY KEY, Name TEXT)', [], QueryContext.Schema);
    await db().reloadTableInfo();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('finds the row of the key the data carries when no pk is given', async () => {
    await GocCountry.create({ Code: 'DE', Name: 'Germany' });
    await GocCountry.create({ Code: 'PL', Name: 'Poland' });

    const country = await GocCountry.getOrCreate(null, { Code: 'DE', Name: 'changed' });

    expect(country.Name).to.eq('Germany');
  });
});
