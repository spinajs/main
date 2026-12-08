import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';
import { extractModelDescriptor, InsertQueryBuilder, Model, ModelBase, Primary, RawQuery } from '@spinajs/orm';
import type { IColumnDescriptor } from '@spinajs/orm';

import { MySqlOrmDriver } from '../src/index.js';

const column = (Name: string, PrimaryKey: boolean, AutoIncrement: boolean): IColumnDescriptor => ({
  Type: PrimaryKey ? 'int' : 'varchar',
  MaxLength: -1,
  Comment: '',
  DefaultValue: null,
  NativeType: PrimaryKey ? 'int' : 'varchar',
  Unsigned: false,
  Nullable: !PrimaryKey,
  PrimaryKey,
  AutoIncrement,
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

@Model('uk_auto')
class UpsertAutoKey extends ModelBase<UpsertAutoKey> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Model('uk_counter')
class UpsertCounterKey extends ModelBase<UpsertCounterKey> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Model('uk_assigned')
class UpsertAssignedKey extends ModelBase<UpsertAssignedKey> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public Name: string;
}

@Model('uk_pair')
class UpsertPairKey extends ModelBase<UpsertPairKey> {
  @Primary()
  public A: number;

  @Primary()
  public B: number;

  public Name: string;
}

extractModelDescriptor(UpsertAutoKey)!.Columns = [column('Id', true, true), column('Name', false, false)];
extractModelDescriptor(UpsertCounterKey)!.Columns = [column('Id', true, false), column('Name', false, false)];
extractModelDescriptor(UpsertAssignedKey)!.Columns = [column('Id', true, true), column('Name', false, false)];
extractModelDescriptor(UpsertPairKey)!.Columns = [column('A', true, true), column('B', true, false), column('Name', false, false)];

describe('mysql upsert of a model with an AUTO_INCREMENT key', function () {
  this.timeout(15000);

  afterEach(() => {
    DI.clearCache();
  });

  async function upsertOf(model: typeof ModelBase | undefined, row: Record<string, unknown>, update: Array<string | RawQuery>, conflict?: string) {
    const driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-upsert-key-test', Driver: 'orm-driver-mysql' }]);
    const insert = driver.Container.resolve(InsertQueryBuilder, [driver, model]).into('t').values(row);
    insert.onDuplicate(conflict).update(update);
    return insert.toDB();
  }

  describe('sets the key through LAST_INSERT_ID(), so a conflicting row reports it even when nothing changes', () => {
    it('before the columns to update', async () => {
      const result = await upsertOf(UpsertAutoKey, { Name: 'n' }, ['Name']);

      expect(result.expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`Name` = VALUES(`Name`)');
      expect(result.bindings).to.deep.eq(['n']);
    });

    it('as the whole clause when the update list is empty', async () => {
      expect((await upsertOf(UpsertAutoKey, { Name: 'n' }, [], 'Name')).expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`)');
    });

    it("before a mixed list, as a model's upsert sends it with the update time bound as update() writes it", async () => {
      const result = await upsertOf(AutoKey, { Name: 'n' }, ['Name', RawQuery.create('`UpdatedAt` = ?', ['2026-12-03 00:00:00.000'])]);

      expect(result.expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`Name` = VALUES(`Name`),`UpdatedAt` = ?');
      expect(result.bindings).to.deep.eq(['n', '2026-12-03 00:00:00.000']);
    });

    it("before a mixed list, as a model's upsert sends it with the update time bound as update() writes it", async () => {
      const result = await upsertOf(AutoKey, { Name: 'n' }, ['Name', RawQuery.create('`UpdatedAt` = ?', ['2026-12-03 00:00:00.000'])]);

      expect(result.expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`Name` = VALUES(`Name`),`UpdatedAt` = ?');
      expect(result.bindings).to.deep.eq(['n', '2026-12-03 00:00:00.000']);
    });

    it('also when the row carries its key: the conflict is then on that key', async () => {
      expect((await upsertOf(UpsertAutoKey, { Id: 5, Name: 'n' }, ['Name'], 'Id')).expression).to.eq('INSERT INTO `t` (`Id`,`Name`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Id` = LAST_INSERT_ID(`Id`),`Name` = VALUES(`Name`)');
    });
  });

  describe('is not added where the database generates no key or no model is known', () => {
    for (const [label, model] of [
      ['a key that is not AUTO_INCREMENT', UpsertCounterKey],
      ['an assigned key', UpsertAssignedKey],
      ['a composite key', UpsertPairKey],
      ['no model', undefined],
    ] as const) {
      it(label, async () => {
        expect((await upsertOf(model, { Name: 'n' }, ['Name'])).expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Name` = VALUES(`Name`)');
        expect((await upsertOf(model, { Name: 'n' }, [], 'Name')).expression).to.eq('INSERT INTO `t` (`Name`) VALUES (?) ON DUPLICATE KEY UPDATE `Name` = `Name`');
      });
    }
  });
});
