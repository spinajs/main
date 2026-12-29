import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { InvalidArgument, NotSupported } from '@spinajs/exceptions';
import { extractModelDescriptor, InsertQueryBuilder, Model, ModelBase, Primary, RawQuery } from '@spinajs/orm';
import type { IColumnDescriptor, IDriverOptions } from '@spinajs/orm';

import { MySqlOrmDriver } from '../src/index.js';

const options: IDriverOptions = { Name: 'mysql-upsert-guard-test', Driver: 'orm-driver-mysql' };

const column = (Name: string, PrimaryKey: boolean): IColumnDescriptor => ({
  Type: PrimaryKey ? 'int' : 'varchar',
  MaxLength: -1,
  Comment: '',
  DefaultValue: null,
  NativeType: PrimaryKey ? 'int' : 'varchar',
  Unsigned: false,
  Nullable: !PrimaryKey,
  PrimaryKey,
  AutoIncrement: PrimaryKey,
  Name,
  Converter: null,
  Schema: 'test',
  Unique: false,
  Uuid: false,
  Ignore: false,
  IsForeignKey: false,
  ForeignKeyDescription: null,
  Aggregate: false,
  Virtual: false,
});

@Model('ug_auto')
class GuardedAutoKey extends ModelBase<GuardedAutoKey> {
  @Primary()
  public Id: number;

  public sku: string;

  public owner: string;
}

extractModelDescriptor(GuardedAutoKey)!.Columns = [column('Id', true), column('sku', false), column('owner', false)];

describe('mysql upsert guarded by whenSame()', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MySqlOrmDriver, [options]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const upsert = (update: Array<string | RawQuery>, guard?: string) => {
    const insert = driver.insert().into('invoice_line').values({ Id: 1, sku: 's', owner: 'a' });
    const duplicate = insert.onDuplicate('Id').update(update);
    if (guard !== undefined) duplicate.whenSame(guard);
    return insert;
  };

  it('updates each column through IF() on the stored guard, and never assigns the guard column', () => {
    expect(upsert(['sku', 'owner'], 'owner').toDB()).to.deep.eq({
      expression: 'INSERT INTO `invoice_line` (`Id`,`sku`,`owner`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `sku` = IF(`owner` = VALUES(`owner`), VALUES(`sku`), `sku`)',
      bindings: [1, 's', 'a'],
    });
  });

  it('without whenSame() compiles as before', () => {
    expect(upsert(['sku', 'owner']).toDB().expression).to.eq('INSERT INTO `invoice_line` (`Id`,`sku`,`owner`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `sku` = VALUES(`sku`),`owner` = VALUES(`owner`)');
  });

  it('refuses a raw expression in the update list', () => {
    expect(() => upsert([RawQuery.create('x = 1')], 'owner').toDB()).to.throw(NotSupported);
  });

  it('refuses a guard column the insert does not write', () => {
    expect(() => upsert(['sku'], 'missing').toDB())
      .to.throw(InvalidArgument)
      .with.property('message')
      .that.contains('missing');
  });

  it('refuses orReplace() beside a guard', () => {
    expect(() => upsert(['sku'], 'owner').orReplace().toDB()).to.throw(NotSupported);
  });

  it('refuses an empty guard column name', () => {
    expect(() => upsert(['sku'], '')).to.throw(InvalidArgument);
  });

  it("keeps the key's LAST_INSERT_ID() first for a model with an AUTO_INCREMENT key", () => {
    const insert = driver.Container.resolve(InsertQueryBuilder, [driver, GuardedAutoKey]).into('ug_auto').values({ sku: 's', owner: 'a' });
    insert.onDuplicate('sku').update(['sku', 'owner']).whenSame('owner');

    expect(insert.toDB().expression).to.eq('INSERT INTO `ug_auto` (`sku`,`owner`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`sku` = IF(`owner` = VALUES(`owner`), VALUES(`sku`), `sku`)');
  });

  it('declares that its upsert honours the guard', () => {
    expect(driver.supportedFeatures().upsertGuard).to.eq(true);
  });

  it('declares that its upsert conflicts on any unique key', () => {
    expect(driver.supportedFeatures().upsertConflict).to.eq('anyUnique');
  });
});
