import '@spinajs/log';
import '@spinajs/orm-sqlite';
import '@spinajs/cache-orm';
import { CacheStore, MemoryCacheStore } from '@spinajs/cache';
import { Cacheable } from '@spinajs/cache-orm';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Connection, Migration, MigrationTransactionMode, Model, ModelBase, Orm, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import '../../src/orm/index.js';
import { SILENT_LOGGER } from './server.js';

/** Never answers a versions read, as the store of the same name in reads.test.ts. */
@NewInstance()
@Injectable(CacheStore)
export class HangingVersionsStore extends MemoryCacheStore {
  public override versions(): Promise<readonly string[]> {
    return new Promise(() => undefined);
  }
}

@Connection('main')
@Model('tag_customer')
@Cacheable()
export class TagCustomer extends ModelBase<TagCustomer> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('main')
@Model('tag_invoice')
@Cacheable({ partitionBy: ['customer_id'] })
export class TagInvoice extends ModelBase<TagInvoice> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;
}

@Connection('main')
@Model('tag_note')
export class TagNote extends ModelBase<TagNote> {
  @Primary()
  public Id: number;

  public Body: string;
}

@Migration('main')
export class CacheHttpTestTables_2026_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('tag_customer', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 64).notNull();
    });
    await connection.schema().createTable('tag_invoice', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('customer_id').notNull();
      table.string('Status', 16).notNull();
    });
    await connection.schema().createTable('tag_note', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.text('Body');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('tag_note').ifExists();
    await connection.schema().dropTable('tag_invoice').ifExists();
    await connection.schema().dropTable('tag_customer').ifExists();
  }
}

const ORM_CONFIG = {
  logger: SILENT_LOGGER,
  db: {
    DefaultConnection: 'main',
    Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'main', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
  },
  cache: { ttlJitter: 0, bus: 'InProcessTagBus', caches: { default: {}, hanging: { store: HangingVersionsStore.name } } },
};

export async function bootOrmApp(): Promise<TestApp> {
  const app = await createTestApp({ config: ORM_CONFIG });
  await migrateTestDatabase(app.container);
  return app;
}

export function mainDriver(): OrmDriver {
  const driver = DI.get(Orm)?.Connections.get('main');
  if (driver === undefined) throw new Error('the main connection is not open');
  return driver;
}

export async function seed(): Promise<void> {
  await TagCustomer.insert([{ Id: 1, Name: 'ann' }]);
  await TagInvoice.insert([
    { Id: 1, customer_id: 1, Status: 'open' },
    { Id: 2, customer_id: 2, Status: 'open' },
  ]);
  await TagNote.insert([{ Id: 1, Body: 'raw' }]);
}
