import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { CatalogReader, Orm } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';

import { SqliteCatalogReader, SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

const driver = () => db().Connections.get('sqlite') as SqliteOrmDriver;

describe('sqlite catalog reader', function () {
  this.timeout(10000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('cr_users', (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Email').unique();
      });
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('registers SqliteCatalogReader for the connection', () => {
    expect(driver().Container.resolve(CatalogReader, [driver()])).to.be.instanceOf(SqliteCatalogReader);
  });

  it('answers every catalog read and sets every catalog flag', async () => {
    expect(driver().supportedFeatures()).to.include({ tableIndexes: true, tableForeignKeys: true, foreignKeyEnforcement: true });
    expect(await driver().schema().foreignKeysEnforced()).to.equal(await driver().foreignKeysEnforced());
  });

  it('reads the columns without the driver member', async () => {
    const forward = sinon.spy(driver(), 'tableInfo');

    expect(await driver().schema().tableInfo('cr_users')).to.not.equal(null);
    expect(forward.called).to.equal(false);
  });
});
