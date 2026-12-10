import type { Class } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { ModelBase, executeSql, extractModelDescriptor, sql } from '@spinajs/orm';
import type { Orm } from '@spinajs/orm';

import { isolationOfModel } from './registry.js';

/** The schema-mode models of `orm`. */
export function placedModels(orm: Orm): Array<Class<ModelBase>> {
  const isModel = (type: unknown): type is Class<ModelBase> => typeof type === 'function' && type.prototype instanceof ModelBase;
  return orm.Models.map((model): unknown => model.type)
    .filter(isModel)
    .filter((type) => isolationOfModel(type) === 'schema');
}

/** A placed table in the shared schema means its migration ran there: every tenant would read and write that one table. */
async function refuseSharedCopies(orm: Orm, models: Array<Class<ModelBase>>): Promise<void> {
  for (const model of models) {
    const descriptor = extractModelDescriptor(model);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    if (!descriptor || !driver) continue;

    // null or no column: the table is not there
    const found: unknown = await driver.tableInfo(descriptor.TableName, driver.Options.Database);
    if (Array.isArray(found) && found.length > 0) {
      throw new InvalidOperation(
        `tenancy-orm: table ${descriptor.TableName} of schema-mode model ${model.name} exists in the shared schema of connection ${driver.Options.Name}; it belongs in the tenant schemas only: mark its migration { PerPlacement: true } and drop the shared copy`,
      );
    }
  }
}

const missingTable = (table: string, model: Class<ModelBase>, schema: string): InvalidOperation =>
  new InvalidOperation(`tenancy-orm: table ${table} of schema-mode model ${model.name} is missing in schema ${schema}; run the tenant's PerPlacement migrations before its first statement`);

/** A placed table missing from `schema` would leave its model with the declared columns only, for every tenant of the process. */
async function requirePlacedTables(orm: Orm, models: Array<Class<ModelBase>>, schema: string): Promise<void> {
  for (const model of models) {
    const descriptor = extractModelDescriptor(model);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    if (!descriptor || !driver) continue;

    const found: unknown = await driver.tableInfo(descriptor.TableName, schema);
    if (!Array.isArray(found) || found.length === 0) {
      throw missingTable(descriptor.TableName, model, schema);
    }
  }
}

/**
 * Every schema-mode table of connection `base` must be in `schema`: the search path resolves a missing one to a shared
 * table. Runs at every open of a tenant connection, so one catalog query (schema mode is PostgreSQL and PGlite only).
 */
export async function requirePlacedTablesOf(orm: Orm, base: string, schema: string): Promise<void> {
  const rows = await executeSql(sql<{ name: string }>`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${schema}`, { connection: base });
  const present = new Set(rows.map((row) => row.name));
  for (const model of placedModels(orm)) {
    const descriptor = extractModelDescriptor(model);
    const connection = descriptor?.Connection;
    if (!descriptor || !connection || orm.Connections.get(connection)?.Options.Name !== base) continue;
    if (!present.has(descriptor.TableName)) {
      throw missingTable(descriptor.TableName, model, schema);
    }
  }
}

/** Reads the columns of the schema-mode models of `orm` from `schema`, through their base connections. */
export async function readPlacedColumns(orm: Orm, schema: string): Promise<void> {
  const models = placedModels(orm);
  if (models.length === 0) return;

  await refuseSharedCopies(orm, models);
  // Before reloadTableInfo: its missing-table branch would mark the model TableMissing for every tenant of the process.
  await requirePlacedTables(orm, models, schema);
  await orm.reloadTableInfo({ models, schema });
}
