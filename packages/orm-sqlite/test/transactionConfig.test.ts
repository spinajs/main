import { Configuration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

const expect = chai.expect;

describe('db.Transaction configuration', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('takes TurnWarnMs as a whole number of ms, 0 for off, and refuses a misspelt key', async () => {
    await DI.resolve(Orm);
    const config = await DI.resolve(Configuration);

    expect(() => config.set('db.Transaction.TurnWarnMs', -1)).to.throw(InvalidConfiguration, 'db.Transaction.TurnWarnMs');
    // a misspelt key must not keep the 30 s default silently
    expect(() => config.set('db.Transaction.TurnWarnMS', 0)).to.throw(InvalidConfiguration, 'db.Transaction.TurnWarnMS');
    config.set('db.Transaction.TurnWarnMs', 0);
    expect(config.get('db.Transaction.TurnWarnMs')).to.eq(0);
  });
});
