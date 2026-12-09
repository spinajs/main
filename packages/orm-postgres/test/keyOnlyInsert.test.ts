import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InsertQueryBuilder, Model, ModelBase, Primary, _prepareColumnDesc, updateModelDescriptor } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

@Model('key_only_counter')
class KeyOnlyCounter extends ModelBase<KeyOnlyCounter> {
  @Primary()
  public Id: number;
}

describe('postgres insert of a model whose only column is a key the database generates', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  before(() => {
    updateModelDescriptor(KeyOnlyCounter, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'Id', Type: 'int', PrimaryKey: true, AutoIncrement: true })];
    });
  });

  beforeEach(async () => {
    driver = await DI.resolve(PostgresOrmDriver, [{ Name: 'postgres-key-only-test', Driver: 'orm-driver-postgres' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const insert = () => driver.Container.resolve(InsertQueryBuilder, [driver, KeyOnlyCounter]).into('key_only_counter').values({});

  it('compiles DEFAULT VALUES', () => {
    expect(insert().toDB()).to.deep.include({ expression: 'INSERT INTO "key_only_counter"  DEFAULT VALUES', bindings: [] });
    expect(insert().orIgnore().toDB().expression).to.eq('INSERT INTO "key_only_counter"  DEFAULT VALUES ON CONFLICT DO NOTHING');
    expect(insert().returning(['Id']).toDB().expression).to.eq('INSERT INTO "key_only_counter"  DEFAULT VALUES  RETURNING "Id"');
  });
});
