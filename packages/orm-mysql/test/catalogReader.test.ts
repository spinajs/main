import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import '@spinajs/log';
import { CatalogReader, columnToSchema } from '@spinajs/orm';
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

  it('reports the length of a bounded text column, the comment and unsigned', async () => {
    const column = (COLUMN_NAME: string, COLUMN_TYPE: string, CHARACTER_MAXIMUM_LENGTH: number | null, COLUMN_COMMENT = '') => ({
      COLUMN_NAME,
      COLUMN_TYPE,
      DATA_TYPE: /^\w+/.exec(COLUMN_TYPE)?.[0],
      CHARACTER_MAXIMUM_LENGTH,
      COLUMN_COMMENT,
      COLUMN_DEFAULT: null,
      IS_NULLABLE: 'NO',
      EXTRA: '',
    });
    const columns = [
      column('Id', 'int unsigned', null),
      column('Total', 'decimal(10,2) unsigned zerofill', null),
      column('Balance', 'int', null),
      column('Name', 'varchar(64)', 64, 'the display name'),
      column('Code', 'char(3)', 3),
      column('Body', 'text', 65535),
      column('Uid', 'binary(16)', 16),
      column('Sign', "enum('signed','int unsigned')", 12),
    ];
    driver.executeOnDb = (stmt: string) => Promise.resolve(stmt.includes('INFORMATION_SCHEMA.COLUMNS') ? columns : stmt.startsWith('SHOW FULL TABLES') ? [{ Table_type: 'BASE TABLE' }] : []);

    const info = await driver.schema().tableInfo('t');

    expect(info.map((c) => [c.Name, c.MaxLength, c.Unsigned, c.Comment])).to.deep.eq([
      ['Id', -1, true, ''],
      ['Total', -1, true, ''],
      ['Balance', -1, false, ''],
      ['Name', 64, false, 'the display name'],
      ['Code', 3, false, ''],
      ['Body', -1, false, ''],
      ['Uid', -1, false, ''],
      ['Sign', -1, false, ''],
    ]);
    expect(columnToSchema(info[3])).to.deep.eq({ type: 'string', maxLength: 64, description: 'the display name' });
  });
});
