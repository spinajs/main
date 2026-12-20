import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { CatalogReader } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';

import { MySqlCatalogReader, MySqlOrmDriver } from '../src/index.js';

describe('mysql catalog reader', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  beforeEach(async () => {
    const options: IDriverOptions = { Name: 'mysql-catalog-reader', Driver: 'orm-driver-mysql', Database: 'shop' };
    driver = await DI.resolve(MySqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('registers MySqlCatalogReader for the connection and sets the index and foreign-key flags', () => {
    expect(driver.Container.resolve(CatalogReader, [driver])).to.be.instanceOf(MySqlCatalogReader);
    expect(driver.supportedFeatures()).to.include({ tableIndexes: true, tableForeignKeys: true });
  });

  it('reads the indexes and keys of the connection database through the schema builder', async () => {
    const sent: unknown[][] = [];
    driver.executeOnDb = (_stmt: string, params: unknown[]) => (sent.push(params), Promise.resolve([]));

    await driver.schema().tableIndexes('t');
    await driver.schema().tableForeignKeys('t');

    expect(sent).to.deep.eq([
      ['t', 'shop'],
      ['t', 'shop'],
    ]);
  });
});
