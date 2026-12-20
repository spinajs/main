import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { CatalogReader } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';

import { MsSqlCatalogReader, MsSqlOrmDriver } from '../src/index.js';

describe('mssql catalog reader', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;

  beforeEach(async () => {
    const options: IDriverOptions = { Name: 'mssql-catalog-reader', Driver: 'orm-driver-mssql', Database: 'test', Options: { Schema: '' } };
    driver = await DI.resolve(MsSqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('registers MsSqlCatalogReader for the connection and sets the index and foreign-key flags', () => {
    expect(driver.Container.resolve(CatalogReader, [driver])).to.be.instanceOf(MsSqlCatalogReader);
    expect(driver.supportedFeatures()).to.include({ tableIndexes: true, tableForeignKeys: true });
  });

  it('reads the indexes and keys of dbo through the schema builder', async () => {
    const sent: unknown[][] = [];
    driver.executeOnDb = (_stmt: string, params: unknown[]) => (sent.push(params), Promise.resolve([]));

    await driver.schema().tableIndexes('t');
    await driver.schema().tableForeignKeys('t');

    expect(sent).to.deep.eq([
      ['t', 'dbo'],
      ['t', 'dbo'],
    ]);
  });
});
