import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { Container, Inject, NewInstance } from '@spinajs/di';
import { Connection, MigrationTransactionMode, Model, ModelBase, Primary, SchemaQueryBuilder } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TENANT_SCHEMA_MARK } from '../../src/index.js';
import { TestTenantModels } from './tenant-models.js';
import { SUITE_TOKEN } from './tenants.js';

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

/** The schema answers the sqlite connection `pc` gives once `install()`ed, as a driver that serves schema isolation would. */
export class FakeSchemas {
  public shared = ['main'];

  /** Thrown by `schemas()`. */
  public refusal: Error | undefined;

  /** Thrown by `optionsForSchemas()`. */
  public optionsRefusal: Error | undefined;

  public install(driver: OrmDriver): void {
    driver.schemas = () => {
      if (this.refusal) throw this.refusal;
      return [...this.shared];
    };
    driver.optionsForSchemas = (schemas: readonly string[], options: IDriverOptions = driver.Options) => {
      if (this.optionsRefusal) throw this.optionsRefusal;
      return { ...options, Options: { Fake: 'fake', Schemas: [...schemas] } };
    };
  }
}

/**
 * The catalog the sqlite connection `pc` answers with once `install()`ed: `tables` in each of `schemas`, nothing
 * elsewhere; while `marked`, each of `schemas` carries the mark of the tenant `t_<id>` names, as seedTenant() writes it,
 * and every schema name is accepted.
 */
export class FakeCatalog {
  public schemas = new Set<string>(['t_acme']);

  public tables = new Set<string>(['pc_docs']);

  public marked = true;

  // A builder is made per schema() call, so the answers live in a subclass registered in the driver's container.
  public install(driver: OrmDriver): void {
    const has = (schema: string | undefined) => schema !== undefined && this.schemas.has(schema);
    const tables = () => this.tables;
    const marked = () => this.marked;

    @NewInstance()
    @Inject(Container)
    class FakeCatalogSchema extends SchemaQueryBuilder {
      public schemaExists(schema: string): Promise<boolean> {
        return Promise.resolve(has(schema));
      }

      public tablesIn(schema?: string): Promise<ReadonlySet<string>> {
        return Promise.resolve(has(schema) ? tables() : new Set<string>());
      }

      public schemaComment(schema: string): Promise<string | null | undefined> {
        return marked() && has(schema) ? Promise.resolve(`${TENANT_SCHEMA_MARK}${schema.replace(/^t_/, '')}:${SUITE_TOKEN}`) : super.schemaComment(schema);
      }

      public schemaNameRefusal(schema: string): string | undefined {
        return marked() ? undefined : super.schemaNameRefusal(schema);
      }
    }

    driver.Container.register(FakeCatalogSchema).as(SchemaQueryBuilder);
  }
}

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };

const SQLITE = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } };

const PC = { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'pc' };

/**
 * sqlite `default` with the tenant table, and sqlite `pc` with no table: no statement of the suite reaches it.
 * `declare` makes the declarations the Orm must see while it boots.
 */
export async function bootContractApp(declare?: (models: TestTenantModels) => void): Promise<TestApp> {
  const app = await createTestApp({
    config: {
      logger: SILENT,
      db: { DefaultConnection: 'sqlite', StrictTableCheck: false, Connections: [SQLITE, PC], Aliases: { tenancy: 'default' } },
      tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0 },
    },
    register: (container) => {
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
