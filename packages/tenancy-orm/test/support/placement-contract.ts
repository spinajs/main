import '@spinajs/log';
import '@spinajs/orm-sqlite';
import type { Class } from '@spinajs/di';
import { Connection, MigrationTransactionMode, Model, ModelBase, Primary } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TenantPlacementDriver } from '../../src/index.js';
import { TestTenantModels } from './tenant-models.js';

/** A shared table of connection `pc`. The connection exists only in the apps of `bootContractApp()`. */
@Connection('pc')
@Model('pc_notes')
export class ContractNote extends ModelBase<ContractNote> {
  @Primary({ generated: 'assigned' })
  public Id: number;
}

/** Declared schema-mode by the suite, which makes `pc` a connection the router places. */
@Connection('pc')
@Model('pc_docs')
export class ContractDoc extends ModelBase<ContractDoc> {
  @Primary({ generated: 'assigned' })
  public Id: number;
}

/** An engine that exists only in tests: it places the connection `pc` and answers from its fields. */
export class FakePlacement extends TenantPlacementDriver {
  public label = 'fake';

  public refusal: Error | undefined;

  public supports(base: OrmDriver): boolean {
    return base.Options.Name === 'pc';
  }

  public sharedSchemas(): string[] {
    if (this.refusal) throw this.refusal;
    return ['main'];
  }

  public withSchemas(options: IDriverOptions, schemas: readonly string[]): IDriverOptions {
    return { ...options, Options: { Fake: this.label, Schemas: [...schemas] } };
  }
}

/** The catalog the sqlite connection `pc` answers with once `install()`ed: `tables` in each of `schemas`, nothing elsewhere. */
export class FakeCatalog {
  public schemas = new Set<string>(['t_acme']);

  public tables = new Set<string>(['pc_docs']);

  public install(driver: OrmDriver): void {
    driver.schemaExists = (schema) => Promise.resolve(this.schemas.has(schema));
    driver.tablesIn = (schema) => Promise.resolve(schema !== undefined && this.schemas.has(schema) ? this.tables : new Set<string>());
  }
}

export class LaterPlacement extends FakePlacement {
  public label = 'later';
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const SQLITE = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } };

const PC = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'pc' };

/**
 * sqlite `default` with the tenant table, and sqlite `pc` with no table: no statement of the suite reaches it.
 * `declare` makes the declarations the Orm must see while it boots.
 */
export async function bootContractApp(drivers: Array<Class<TenantPlacementDriver>>, declare?: (models: TestTenantModels) => void): Promise<TestApp> {
  const app = await createTestApp({
    config: {
      logger: SILENT,
      db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: [SQLITE, PC], Aliases: { tenancy: 'default' } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0 },
    },
    register: (container) => {
      for (const driver of drivers) container.register(driver).as(TenantPlacementDriver);
      declare?.(container.resolve(TestTenantModels));
    },
  });

  try {
    await migrateTestDatabase(app.container);
  } catch (err) {
    await app.dispose();
    throw err;
  }

  return app;
}
