import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

// Entity and Key are exact(): MySQL's default collation would match them case- and accent-insensitively.
@Migration('default')
export class CustomFields_2026_12_31_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('custom_field_definitions', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Entity', 128).notNull().exact();
      table.string('Key', 63).notNull().exact();
      table.string('Type', 16).notNull();
      table.text('Labels').notNull();
      table.text('Options');
      table.boolean('Required').notNull();
      table.text('Default');
      table.boolean('Filterable').notNull();
      table.boolean('Sortable').notNull();
      table.boolean('Searchable').notNull();
      table.int('Position').notNull();
      table.int('Revision').notNull();
      table.dateTime('CreatedAt').notNull();
      table.dateTime('UpdatedAt');
    });
    await connection.index().unique().table('custom_field_definitions').name('custom_field_definitions_entity_key').columns(['Entity', 'Key']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('custom_field_definitions');
  }
}
