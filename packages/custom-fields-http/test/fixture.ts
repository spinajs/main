import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { CustomFieldDefinitions, CustomFields } from '@spinajs/custom-fields';
import type { CustomFieldInput, CustomFieldsRow } from '@spinajs/custom-fields';
import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OrmMigration, Primary, Sortable } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { Filterable, Searchable } from '@spinajs/orm-http';
import type { TestApp } from '@spinajs/testing';
import packageConfig from '../src/config/custom-fields-http.js';
import '../src/index.js';

export const CONFIG = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
  db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations' } }] },
};

/** An app with a list route and the routes of this package. Each server needs the same folders: a process scans them once. */
export function serverConfig() {
  const provider = (name: string, basePath: string) => ({ service: 'fsNative', name, basePath });
  const temp = join(tmpdir(), 'spinajs-custom-fields-http');
  return {
    ...CONFIG,
    system: { dirs: { controllers: [resolve('test/controllers'), resolve('src/controllers')] } },
    authz: { permissions: packageConfig.authz.permissions, combine: { default: { algorithm: 'deny-overrides' } } },
    http: { port: 0 },
    fs: { defaultProvider: 'fs-temp', providers: [provider('fs-temp', temp), provider('__fs_controller_cache__', temp), provider('__fs_http_response_templates__', resolve('../http/src/views/responses'))] },
  };
}

@Migration('default')
export class CfhFixture_2027_01_05_02_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    for (const table of ['cfx_customers', 'cfx_notes']) {
      await connection.schema().createTable(table, (t) => {
        t.int('Id').primaryKey().autoIncrement();
        t.string('Name', 64).notNull();
      });
    }
    await connection.schema().createTable('cfx_customers_metadata', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Key', 255).notNull();
      t.enum('Type', ['number', 'float', 'string', 'json', 'boolean', 'datetime']).notNull();
      t.text('Value');
      t.int('customer_id');
    });
    await connection.index().unique().table('cfx_customers_metadata').name('cfx_customer_meta_key').columns(['customer_id', 'Key']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const table of ['cfx_customers_metadata', 'cfx_notes', 'cfx_customers']) {
      await connection.schema().dropTable(table);
    }
  }
}

@Connection('default')
@Model('cfx_customers_metadata')
export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
  @Hidden()
  public customer_id: number;
}

@CustomFields()
@Connection('default')
@Model('cfx_customers')
export class Customer extends ModelBase<Customer> {
  declare customFields: CustomFieldsRow['customFields'];

  @Primary()
  @Sortable()
  public Id: number;

  @Filterable(['eq'])
  @Searchable()
  public Name: string;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Customer>;
}

/** Not marked. */
@Connection('default')
@Model('cfx_notes')
export class Note extends ModelBase<Note> {
  @Primary()
  public Id: number;

  public Name: string;
}

const choices = ['a', 'b'].map((value) => ({ value, labels: { en: value } }));
const FIELDS: CustomFieldInput[] = [
  { key: 'rate', type: 'number', labels: { en: 'Rate' }, filterable: true, sortable: true },
  { key: 'due', type: 'date', labels: { en: 'Due' }, filterable: true, default: '2027-01-31' },
  { key: 'seen', type: 'datetime', labels: { en: 'Seen' } },
  { key: 'tags', type: 'multi-enum', labels: { en: 'Tags' }, options: { choices }, filterable: true },
  { key: 'note', type: 'text', labels: { en: 'Note' }, searchable: true },
  { key: 'secret', type: 'string', labels: { en: 'Secret' } },
];

/** Three customers with values, one without. */
export async function seed(app: TestApp): Promise<void> {
  const definitions = await app.resolve(CustomFieldDefinitions);
  for (const field of FIELDS) await definitions.define('cfx_customers', field);
  await Customer.insert(['acme', 'bolt', 'cord', 'dune'].map((Name, i) => ({ Id: i + 1, Name })));
  await Note.insert({ Id: 1, Name: 'plain' });
  const values = [
    { rate: 9, due: '2026-12-19', seen: '2026-12-19T11:00:00+01:00', tags: ['b', 'a'], note: 'Call 50% first' },
    { rate: 10.5, tags: ['b'], secret: 'call' },
    { rate: 100, note: 'later' },
  ];
  for (const [i, row] of values.entries()) await (await Customer.getOrFail(i + 1)).customFields().stage(row).save();
}
