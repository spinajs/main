import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

const TABLES = ['ct_node', 'ct_order_tag', 'ct_order_item', 'ct_order', 'ct_tag', 'ct_client'];

@Migration('default')
export class CacheTransparencyTables_2026_11_25_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('ct_client', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 32).notNull();
    });
    await connection.schema().createTable('ct_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 32).notNull();
    });
    await connection.schema().createTable('ct_order', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('Total').notNull();
      table.int('client_id');
    });
    await connection.schema().createTable('ct_order_item', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Sku', 16).notNull();
      table.int('Qty').notNull();
      table.int('order_id');
    });
    await connection.schema().createTable('ct_order_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('order_id').notNull();
      table.int('tag_id').notNull();
      table.string('Note', 32);
    });
    await connection.schema().createTable('ct_node', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 32).notNull();
      table.int('parent_id');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const table of TABLES) {
      await connection.schema().dropTable(table).ifExists();
    }
  }
}
