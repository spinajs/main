import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { InsertQueryBuilder, Model, ModelBase, Primary, _prepareColumnDesc, updateModelDescriptor } from '@spinajs/orm';

import { PostgresOrmDriver } from '../src/index.js';

@Model('key_only_counter')
class KeyOnlyCounter extends ModelBase<KeyOnlyCounter> {
  @Primary()
  public Id: number;
}

@Model('key_only_defaulted')
class KeyOnlyDefaulted extends ModelBase<KeyOnlyDefaulted> {
  @Primary()
  public Id: string;
}

@Model('key_only_pair')
class KeyOnlyPair extends ModelBase<KeyOnlyPair> {
  @Primary()
  public A: number;

  @Primary()
  public B: number;
}

@Model('key_only_assigned')
class KeyOnlyAssigned extends ModelBase<KeyOnlyAssigned> {
  @Primary({ generated: 'assigned' })
  public Id: number;
}

describe('postgres insert of a model whose only column is a key the database generates', function () {
  this.timeout(15000);

  let driver: PostgresOrmDriver;

  before(() => {
    updateModelDescriptor(KeyOnlyCounter, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'Id', Type: 'int', PrimaryKey: true, AutoIncrement: true })];
    });
    updateModelDescriptor(KeyOnlyDefaulted, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'Id', Type: 'uuid', PrimaryKey: true, DefaultValue: 'gen_random_uuid()' })];
    });
    updateModelDescriptor(KeyOnlyPair, (d) => {
      d.Columns = [_prepareColumnDesc({ Name: 'A', Type: 'int', PrimaryKey: true }), _prepareColumnDesc({ Name: 'B', Type: 'int', PrimaryKey: true })];
    });
    updateModelDescriptor(KeyOnlyAssigned, (d) => {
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

  const insertOf = (model: Constructor<ModelBase>, table: string) => driver.Container.resolve(InsertQueryBuilder, [driver, model]).into(table).values({});

  it('compiles DEFAULT VALUES for a key the column default fills', () => {
    expect(insertOf(KeyOnlyDefaulted, 'key_only_defaulted').toDB().expression).to.eq('INSERT INTO "key_only_defaulted"  DEFAULT VALUES');
  });

  it('still refuses a composite key no default fills', () => {
    expect(() => insertOf(KeyOnlyPair, 'key_only_pair').toDB()).to.throw(InvalidArgument, 'invalid column count');
  });

  it('still refuses an assigned key left empty', () => {
    expect(() => insertOf(KeyOnlyAssigned, 'key_only_assigned').toDB()).to.throw(InvalidArgument, 'invalid column count');
  });
});
