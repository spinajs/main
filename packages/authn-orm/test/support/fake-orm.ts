/** An Orm whose `'default'` connection is a recording MySQL or MSSQL driver, so model queries compile for that dialect. */
import type { IContainer } from '@spinajs/di';
import { Orm, extractModelDescriptor } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { createTestApp } from '@spinajs/testing';

import { bootSqlite } from './db.js';
import { DescribedTables, FakeMsSql, FakeMySql } from './fake-drivers.js';
import type { Recording } from './fake-drivers.js';

const DRIVERS = { mysql: FakeMySql, mssql: FakeMsSql };

/** The tables of the models as the migration creates them: the Orm attaches converters only to columns it finds there. The type names are those of SQLite. */
async function migratedTables(): Promise<DescribedTables> {
  const db = await bootSqlite();
  try {
    const tables = new DescribedTables();
    for (const { type } of db.orm.Models) {
      const table = extractModelDescriptor(type)!.TableName;
      tables.set(table, await db.driver.schema().tableInfo(table));
    }
    return tables;
  } finally {
    await db.dispose();
  }
}

export interface FakeOrm {
  readonly driver: OrmDriver & Recording;
  readonly container: IContainer;
  dispose(): Promise<void>;
}

/** Boots an Orm on a recording driver; `executed` starts empty after the boot. */
export async function bootFakeOrm(dialect: keyof typeof DRIVERS): Promise<FakeOrm> {
  const Driver = `orm-driver-fake-${dialect}`;
  const tables = await migratedTables();
  const app = await createTestApp({
    scope: 'child',
    // the recording driver keeps no tracking table: the boot must not ask it about the migrations this process registers
    config: { throttle: { secret: 't'.repeat(32) }, db: { DefaultConnection: 'default', MigrationCheck: 'off', Connections: [{ Name: 'default', Driver }] } },
    register: (container) => {
      container.register(() => tables).as(DescribedTables);
      container.register(DRIVERS[dialect]).as(Driver);
    },
  });
  const orm = await app.container.resolve(Orm);
  const driver = orm.Connections.get('default') as OrmDriver & Recording;
  driver.executed = [];

  return { driver, container: app.container, dispose: () => app.dispose() };
}
