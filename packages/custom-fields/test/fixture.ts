import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { BelongsTo, Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OrmMigration, Primary, SingleRelation } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CustomFields } from '../src/index.js';

const CONFIG = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
  db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations' } }] },
};

/** One app per describe, so the definitions a `before` writes stay for its tests. */
export function useCustomFieldsApp(): void {
  let app: TestApp | undefined;
  before(async () => {
    app = await createTestApp({ config: CONFIG });
    await migrateTestDatabase(app.container);
  });
  after(async () => {
    await app?.dispose();
    app = undefined;
  });
}

@Migration('default')
export class CustomFieldsFixture_2026_12_31_01_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('cfx_customers', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 64).notNull();
    });
    await connection.schema().createTable('cfx_customers_metadata', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Key', 255).notNull();
      table.enum('Type', ['number', 'float', 'string', 'json', 'boolean', 'datetime']).notNull();
      table.text('Value');
      table.int('customer_id').notNull();
    });
    await connection.index().unique().table('cfx_customers_metadata').name('cfx_customer_meta_key').columns(['customer_id', 'Key']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('cfx_customers_metadata');
    await connection.schema().dropTable('cfx_customers');
  }
}

@Connection('default')
@Model('cfx_customers_metadata')
export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
  @Hidden()
  @BelongsTo('Customer')
  public Customer: SingleRelation<Customer>;

  @Hidden()
  public customer_id: number;
}

@CustomFields()
@Connection('default')
@Model('cfx_customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Customer>;
}
