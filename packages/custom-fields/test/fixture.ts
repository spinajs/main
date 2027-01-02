import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DI } from '@spinajs/di';
import { Archived, BelongsTo, Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OrmMigration, Primary, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { DateTime } from 'luxon';
import { CustomFieldDefinition, CustomFieldModels, CustomFieldValues, CustomFields } from '../src/index.js';
import type { CustomFieldDefinitions, CustomFieldInput, CustomFieldsRow } from '../src/index.js';

const CONFIG = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
  // One test needs a model whose table does not exist.
  db: { StrictTableCheck: false, DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations' } }] },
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
      table.dateTime('DeletedAt');
      table.dateTime('ArchivedAt');
    });
    await connection.schema().createTable('cfx_suppliers', (table) => {
      table.int('Id').primaryKey().autoIncrement();
    });
    await connection.schema().createTable('cfx_customers_metadata', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Key', 255).notNull();
      table.enum('Type', ['number', 'float', 'string', 'json', 'boolean', 'datetime']).notNull();
      table.text('Value');
      table.int('customer_id');
      table.int('supplier_id');
    });
    await connection.index().unique().table('cfx_customers_metadata').name('cfx_customer_meta_key').columns(['customer_id', 'Key']);
    await connection.schema().createTable('cfx_parcels', (table) => {
      table.int('Id').primaryKey().autoIncrement();
    });
    await connection.schema().createTable('cfx_parcels_metadata', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Key', 255).notNull();
      table.enum('Type', ['number', 'float', 'string', 'json', 'boolean', 'datetime']).notNull();
      table.text('Value');
      table.int('parcel_id');
      table.dateTime('DeletedAt');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('cfx_parcels_metadata');
    await connection.schema().dropTable('cfx_parcels');
    await connection.schema().dropTable('cfx_customers_metadata');
    await connection.schema().dropTable('cfx_suppliers');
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
  public customer_id: number | null;

  @Hidden()
  public supplier_id: number | null;
}

@CustomFields()
@Connection('default')
@Model('cfx_customers')
export class Customer extends ModelBase<Customer> {
  declare customFields: CustomFieldsRow['customFields'];

  declare _customFields: CustomFieldsRow['_customFields'];

  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Customer>;
}

/** A second marked model that keeps its values in the metadata table of the customers. */
@CustomFields()
@Connection('default')
@Model('cfx_suppliers')
export class Supplier extends ModelBase<Supplier> {
  declare customFields: CustomFieldsRow['customFields'];

  @Primary()
  public Id: number;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'supplier_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Supplier>;
}

@Connection('default')
@Model('cfx_parcels_metadata')
export class ParcelMetadata extends MetadataModel<ParcelMetadata> {
  @Hidden()
  public parcel_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;
}

/** Keeps the removed values of its custom fields. */
@CustomFields()
@Connection('default')
@Model('cfx_parcels')
export class Parcel extends ModelBase<Parcel> {
  declare customFields: CustomFieldsRow['customFields'];

  declare _customFields: CustomFieldsRow['_customFields'];

  @Primary()
  public Id: number;

  @Hidden()
  @HasMany(ParcelMetadata, { foreignKey: 'parcel_id' })
  public Metadata: MetadataRelation<ParcelMetadata, Parcel>;
}

/** Three customers and one supplier, without definitions and values. */
export async function resetRows(): Promise<void> {
  await CustomFieldDefinition.truncate();
  await CustomerMetadata.truncate();
  await Customer.truncate();
  await Supplier.truncate();
  await Customer.insert([
    { Id: 1, Name: 'acme' },
    { Id: 2, Name: 'bolt' },
    { Id: 3, Name: 'cord' },
  ]);
  await Supplier.insert({ Id: 1 });
}

const choices = (...values: string[]) => ({ choices: values.map((value) => ({ value, labels: { en: value } })) });
const QUERIED: CustomFieldInput[] = [
  { key: 'rate', type: 'number', labels: { en: 'Rate' }, options: { min: 1 }, sortable: true },
  { key: 'level', type: 'integer', labels: { en: 'Level' } },
  { key: 'due', type: 'date', labels: { en: 'Due' } },
  { key: 'seen', type: 'datetime', labels: { en: 'Seen' } },
  { key: 'color', type: 'enum', labels: { en: 'Color' }, options: choices('red', 'blue') },
  { key: 'tags', type: 'multi-enum', labels: { en: 'Tags' }, options: choices('a', 'b') },
  { key: 'title', type: 'string', labels: { en: 'Title' }, options: { minLength: 4 } },
  { key: 'active', type: 'boolean', labels: { en: 'Active' }, sortable: true },
];

/** Two more customers, and values for the first three of the five. Answers the definitions by key. */
export async function seedFields(definitions: CustomFieldDefinitions): Promise<Record<string, CustomFieldDefinition>> {
  await Customer.insert([
    { Id: 4, Name: 'dune' },
    { Id: 5, Name: 'echo' },
  ]);
  const fields: Record<string, CustomFieldDefinition> = {};
  for (const field of QUERIED) fields[field.key] = await definitions.define('cfx_customers', field);
  const values = [
    { rate: 9, level: 1, due: '2026-12-19', seen: '2026-12-19T08:00:00Z', color: 'red', tags: ['b', 'a'], title: 'alpha 100%', active: true },
    { rate: 10.5, level: 2, due: '2027-01-10', seen: '2026-12-19T11:00:00+01:00', color: 'blue', tags: ['a'], title: 'beta', active: false },
    { rate: 100, level: 3, due: '2026-12-31', seen: '2026-12-18T10:00:00Z', color: 'red', tags: ['b'], title: 'alphabet', active: true },
  ];
  for (const [i, row] of values.entries()) await (await Customer.getOrFail(i + 1)).customFields().stage(row).save();
  return fields;
}

export async function storeValue(owner: { customer_id?: number; supplier_id?: number }, key: string, type: CustomerMetadata['Type'], value: unknown): Promise<void> {
  const row = new CustomerMetadata();
  row.customer_id = owner.customer_id ?? null;
  row.supplier_id = owner.supplier_id ?? null;
  row.Key = key;
  row.Value = value;
  row.Type = type;
  await row.insert();
}

/** Fails once the removals ran, before the other values are written. */
class FailingValues extends CustomFieldValues {
  protected override newRow(): never {
    throw new Error('the next statement failed');
  }
}

export function failingValues(row: Customer): CustomFieldValues {
  const spec = DI.resolve(CustomFieldModels).of(Customer);
  if (spec === undefined) throw new Error('Customer is not marked');
  return new FailingValues(row, spec);
}

/** `customer 1 cf:color string` per value. Raw rows, because a hydrated metadata row derives its Type from its value. */
export async function storedValues(): Promise<string[]> {
  const rows = await CustomerMetadata.query().asRaw<{ customer_id: number | null; supplier_id: number | null; Key: string; Type: string }[]>();
  return rows.map((m) => `${m.supplier_id === null ? `customer ${m.customer_id}` : `supplier ${m.supplier_id}`} ${m.Key} ${m.Type}`).sort();
}
