import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { CacheTagLog_2026_11_17_00_00_00 } from '../../src/index.js';

@Migration('main')
export class CacheOrmTestTables_2026_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customer', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 64).notNull();
    });
    await connection.schema().createTable('invoice', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('customer_id').notNull();
      table.string('Status', 16).notNull();
      table.int('Total').notNull();
    });
    await connection.schema().createTable('ticket', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('Status').notNull();
    });
    await connection.schema().createTable('booking', (table) => {
      table.binary('Id', 16).primaryKey();
      table.binary('CustomerId', 16).notNull();
    });
    await connection.schema().createTable('note', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.text('Body');
    });
    await connection.schema().createTable('shop_note', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.text('Body');
    });
    await connection.schema().createTable('note_archive', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.text('Body');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('note_archive').ifExists();
    await connection.schema().dropTable('shop_note').ifExists();
    await connection.schema().dropTable('note').ifExists();
    await connection.schema().dropTable('booking').ifExists();
    await connection.schema().dropTable('ticket').ifExists();
    await connection.schema().dropTable('invoice').ifExists();
    await connection.schema().dropTable('customer').ifExists();
  }
}

@Migration('reports')
export class CacheOrmTestReports_2026_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('report', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Title', 64).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('report').ifExists();
  }
}

// The recipe of docs/cache-orm/03-tag-log.md for a connection other than the default one.
@Migration('reports')
export class CacheTagLogReports_2026_11_17_00_00_01 extends CacheTagLog_2026_11_17_00_00_00 {}
