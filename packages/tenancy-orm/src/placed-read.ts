import type { Class } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { ModelBase, extractModelDescriptor } from '@spinajs/orm';
import type { Orm, OrmDriver } from '@spinajs/orm';

import { TenantModels } from './tenant-models.js';

function schemaRefusal(driver: OrmDriver, err: unknown): unknown {
  if (!(err instanceof NotSupported)) return err;
  return new NotSupported(`tenancy-orm: connection ${driver.Options.Name}, which uses ${String(driver.Options.Driver)}, cannot serve schema isolation: ${err.message} (TEN006)`, err);
}

/** `ask()`, with a `NotSupported` of the driver of `driver` turned into the refusal of schema isolation on that connection. */
export function askSchemaDriver<T>(driver: OrmDriver, ask: () => T): T {
  try {
    return ask();
  } catch (err) {
    throw schemaRefusal(driver, err);
  }
}

/** `askSchemaDriver()` for a question the driver answers asynchronously. */
export async function askSchemaDriverAsync<T>(driver: OrmDriver, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    throw schemaRefusal(driver, err);
  }
}

/** The schemas `driver` reads, in lookup order; refused (TEN006) when its driver cannot open a connection on them. */
export function isolationSchemasOf(driver: OrmDriver): string[] {
  return askSchemaDriver(driver, () => {
    const shared = driver.schemas();
    // only refuses: a driver can list its schemas and still be unable to open a connection on them
    driver.optionsForSchemas(shared);
    return shared;
  });
}

/** The schema-mode models of `orm`. */
export function placedModels(orm: Orm): Array<Class<ModelBase>> {
  const isModel = (type: unknown): type is Class<ModelBase> => typeof type === 'function' && type.prototype instanceof ModelBase;
  const models = orm.Container.resolve(TenantModels);
  return orm.Models.map((model): unknown => model.type)
    .filter(isModel)
    .filter((type) => models.isolationOf(type) === 'schema');
}

interface PlacedTable {
  readonly model: Class<ModelBase>;
  readonly table: string;
}

/** The tables of `models`, grouped by the driver of their connection. */
function tablesByConnection(orm: Orm, models: Array<Class<ModelBase>>): Map<OrmDriver, PlacedTable[]> {
  const grouped = new Map<OrmDriver, PlacedTable[]>();
  for (const model of models) {
    const descriptor = extractModelDescriptor(model);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    if (!descriptor || !driver) continue;
    grouped.set(driver, [...(grouped.get(driver) ?? []), { model, table: descriptor.TableName }]);
  }
  return grouped;
}

/** A placed table in the shared schema means its migration ran there: every tenant would read and write that one table. */
async function refuseSharedCopies(orm: Orm, models: Array<Class<ModelBase>>): Promise<void> {
  for (const [driver, placed] of tablesByConnection(orm, models)) {
    const shared = new Set<string>();
    for (const schema of isolationSchemasOf(driver)) {
      for (const table of await driver.schema().tablesIn(schema)) shared.add(table);
    }

    const copy = placed.find(({ table }) => shared.has(table));
    if (copy) {
      throw new InvalidOperation(
        `tenancy-orm: table ${copy.table} of schema-mode model ${copy.model.name} exists in the shared schema of connection ${driver.Options.Name}; it belongs in the tenant schemas only: mark its migration { PerPlacement: true } and drop the shared copy`,
      );
    }
  }
}

const missingTable = (table: string, model: Class<ModelBase>, schema: string): InvalidOperation =>
  new InvalidOperation(`tenancy-orm: table ${table} of schema-mode model ${model.name} is missing in schema ${schema}; run the tenant's PerPlacement migrations before its first statement`);

/** A placed table missing from `schema` would leave its model with the declared columns only, for every tenant of the process. */
async function requirePlacedTables(orm: Orm, models: Array<Class<ModelBase>>, schema: string): Promise<void> {
  for (const driver of tablesByConnection(orm, models).keys()) {
    requirePlacedTablesOf(orm, driver.Options.Name, schema, await driver.schema().tablesIn(schema));
  }
}

/**
 * Every schema-mode table of connection `base` must be among `present`, the tables of `schema`: a connection that falls
 * back to the shared schemas resolves a missing one to a shared table. Runs at every open of a tenant connection.
 */
export function requirePlacedTablesOf(orm: Orm, base: string, schema: string, present: ReadonlySet<string>): void {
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
