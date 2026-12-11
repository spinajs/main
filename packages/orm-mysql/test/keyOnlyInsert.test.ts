import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InsertQueryBuilder, Model, ModelBase, Primary, _prepareColumnDesc, updateModelDescriptor } from '@spinajs/orm';

import { MySqlOrmDriver } from '../src/index.js';

@Model('key_only_counter')
class KeyOnlyCounter extends ModelBase<KeyOnlyCounter> {
  @Primary()
  public Id: number;
}

describe('mysql insert of a model whose only column is a key the database generates', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  before(() => {
    updateModelDescriptor(KeyOnlyCounter, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'Id', Type: 'int', PrimaryKey: true, AutoIncrement: true })];
    });
  });

  beforeEach(async () => {
    driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-key-only-test', Driver: 'orm-driver-mysql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const insert = () => driver.Container.resolve(InsertQueryBuilder, [driver, KeyOnlyCounter]).into('key_only_counter').values({});

  it('compiles an empty column list and an empty row', () => {
    expect(insert().toDB()).to.deep.include({ expression: 'INSERT INTO `key_only_counter` () VALUES ()', bindings: [] });
    expect(insert().orIgnore().toDB().expression).to.eq('INSERT IGNORE INTO `key_only_counter` () VALUES ()');
  });
});
