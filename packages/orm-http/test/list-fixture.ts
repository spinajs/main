import { Ajv } from 'ajv';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { BelongsTo, Connection, DateTime as DateTimeColumn, Hidden, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, SingleRelation, Sortable } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { DateTime } from 'luxon';
import '@spinajs/log';

import { TestConfiguration } from './common.js';
import '../src/extension.js';
import '../src/builders.js';
import '../src/aggregate.js';
import { Aggregatable, Filterable, Groupable, Includable, Searchable } from '../src/decorators.js';
import { installFilterStatics } from './filter-statics.js';

/** More than an export reads in one statement. */
export const SHIPMENTS = 501;

@Migration('default')
export class ListQueries_2026_11_13_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lq_customer', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Name', 64).notNull();
    });
    await connection.schema().createTable('lq_order', (table) => {
      table.int('Id').primaryKey().notNull();
      table.int('CustomerId').notNull();
      table.string('Status', 16).notNull();
      table.int('Amount').notNull();
      table.string('Note', 64);
    });

    await connection.insert().into('lq_customer').values({ Id: 1, Name: 'acme' });
    await connection.insert().into('lq_customer').values({ Id: 2, Name: 'bolt' });
    await connection.insert().into('lq_customer').values({ Id: 3, Name: 'core' });

    await connection.insert().into('lq_order').values({ Id: 1, CustomerId: 1, Status: 'open', Amount: 100, Note: 'urgent delivery' });
    await connection.insert().into('lq_order').values({ Id: 2, CustomerId: 1, Status: 'paid', Amount: 250, Note: null });
    await connection.insert().into('lq_order').values({ Id: 3, CustomerId: 2, Status: 'open', Amount: 40, Note: '' });
    await connection.insert().into('lq_order').values({ Id: 4, CustomerId: 2, Status: 'open', Amount: 60, Note: 'call first' });
    await connection.insert().into('lq_order').values({ Id: 5, CustomerId: 3, Status: 'paid', Amount: 500, Note: 'urgent' });
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}

@Migration('default')
export class ListSemantics_2026_11_14_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lq_memo', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Text', 64);
      table.string('Kind', 16);
    });

    await connection.insert().into('lq_memo').values({ Id: 1, Text: '100% sure', Kind: 'a' });
    await connection.insert().into('lq_memo').values({ Id: 2, Text: 'snake_case', Kind: 'a' });
    await connection.insert().into('lq_memo').values({ Id: 3, Text: null, Kind: null });
    await connection.insert().into('lq_memo').values({ Id: 4, Text: '', Kind: '' });
    await connection.insert().into('lq_memo').values({ Id: 5, Text: '   ', Kind: '' });
    await connection.insert().into('lq_memo').values({ Id: 6, Text: 'plain', Kind: 'a' });
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}

@Migration('default')
export class ListExport_2026_11_15_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lq_shipment', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Code', 16);
      table.string('Secret', 16).notNull();
      table.dateTime('SentAt');
    });

    const rows = Array.from({ length: SHIPMENTS }, (_, i) => ({ Id: i + 1, Code: i % 2 ? `c${i + 1}` : null, Secret: `s${i + 1}`, SentAt: '2026-11-15 10:30:00.000' }));
    await connection.insert().into('lq_shipment').values(rows);
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}

@Migration('default')
export class ListKeys_2026_11_16_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lq_leg', (table) => {
      table.int('Trip').notNull();
      table.int('Stop').notNull();
    });
    await connection.insert().into('lq_leg').values({ Trip: 1, Stop: 1 });
    await connection.insert().into('lq_leg').values({ Trip: 1, Stop: 2 });
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}

@Connection('default')
@Model('lq_customer')
export class Customer extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Name: string;
}

@Connection('default')
@Model('lq_order')
export class Order extends ModelBase {
  @Primary()
  @Sortable()
  @Filterable(['eq', 'in'])
  public Id: number;

  @Groupable()
  @Filterable(['eq', 'in'])
  public CustomerId: number;

  @Groupable()
  @Sortable()
  @Searchable()
  @Filterable(['eq', 'neq', 'in'])
  public Status: string;

  @Aggregatable(['sum', 'avg', 'min', 'max'])
  @Sortable()
  @Filterable(['eq', 'gt', 'gte', 'lt', 'lte'])
  public Amount: number;

  @Searchable()
  @Filterable(['like', 'nlike', 'b-like', 'nb-like', 'e-like', 'ne-like', 'empty', 'nempty', 'isnull'])
  public Note: string;

  @Includable()
  @BelongsTo(Customer, 'CustomerId')
  public Customer: SingleRelation<Customer>;
}

@Connection('default')
@Model('lq_memo')
export class Memo extends ModelBase {
  @Primary()
  public Id: number;

  @Aggregatable(['min', 'max'])
  @Filterable(['neq', 'nin', 'like', 'nlike', 'b-like', 'nb-like', 'e-like', 'ne-like', 'empty', 'nempty', 'isnull'])
  public Text: string;

  @Groupable()
  public Kind: string;
}

@Connection('default')
@Model('lq_shipment')
export class Shipment extends ModelBase {
  @Primary()
  public Id: number;

  @Sortable()
  public Code: string;

  @Hidden()
  @Sortable()
  public Secret: string;

  @DateTimeColumn()
  public SentAt: DateTime;
}

/** A composite primary key. */
@Connection('default')
@Model('lq_leg')
export class Leg extends ModelBase {
  @Primary()
  public Trip: number;

  @Primary()
  @Sortable()
  public Stop: number;
}

export const LIST_MODELS = [Order, Customer, Memo, Shipment, Leg];

/** Boots the ORM on SQLite in memory with the fixture migrated and orm-http's statics installed. */
export async function bootListFixture(): Promise<void> {
  // migrateTestDatabase() refuses a container in which an earlier suite booted the Orm
  DI.clearCache();
  DI.register(TestConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }
  await migrateTestDatabase();

  for (const model of LIST_MODELS) {
    installFilterStatics(model);
  }
}

export const idsOf = (rows: { Id: number }[]): number[] => rows.map((row) => row.Id).sort((a, b) => a - b);

/** A validator of `schema`, compiled as a client of the generated schema would. */
export const compileSchema = (schema: object): ((data: unknown) => boolean) => new Ajv().compile(schema);
