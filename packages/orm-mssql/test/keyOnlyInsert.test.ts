import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InsertQueryBuilder, Model, ModelBase, Primary, _prepareColumnDesc, updateModelDescriptor } from '@spinajs/orm';

import { MsSqlOrmDriver } from '../src/index.js';

@Model('key_only_counter')
class KeyOnlyCounter extends ModelBase<KeyOnlyCounter> {
  @Primary()
  public Id: number;
}

describe('mssql insert of a model whose only column is a key the database generates', function () {
  this.timeout(15000);

  let driver: MsSqlOrmDriver;

  before(() => {
    updateModelDescriptor(KeyOnlyCounter, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'Id', Type: 'int', PrimaryKey: true, AutoIncrement: true })];
    });
  });

  beforeEach(async () => {
    driver = await DI.resolve(MsSqlOrmDriver, [{ Name: 'mssql-key-only-test', Driver: 'orm-driver-mssql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const insert = () => driver.Container.resolve(InsertQueryBuilder, [driver, KeyOnlyCounter]).into('key_only_counter').values({});

  it('compiles DEFAULT VALUES after the OUTPUT clause', () => {
    const { expression, bindings } = insert().toDB();

    expect(expression).to.include('INSERT INTO [key_only_counter]   OUTPUT inserted.[Id] INTO @spinajs_keys DEFAULT VALUES;');
    expect(expression, 'without SELECT on the key').to.include('INSERT INTO [key_only_counter]   DEFAULT VALUES;');
    expect(bindings).to.deep.eq([]);
  });
});
