import type { Class } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { ModelBase, extractModelDescriptor } from '@spinajs/orm';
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

/** A placed table missing from `schema` would leave its model with the declared columns only, for every tenant of the process. */
async function requirePlacedTables(orm: Orm, models: Array<Class<ModelBase>>, schema: string): Promise<void> {
  for (const model of models) {
    const descriptor = extractModelDescriptor(model);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    if (!descriptor || !driver) continue;

    const found: unknown = await driver.tableInfo(descriptor.TableName, schema);
    if (!Array.isArray(found) || found.length === 0) {
      throw new InvalidOperation(`tenancy-orm: table ${descriptor.TableName} of schema-mode model ${model.name} is missing in schema ${schema}; run the tenant's PerPlacement migrations before its first statement`);
    }
  }
}

/** Every schema-mode table of connection `base` must be in `schema`: the search path resolves a missing one to a shared table. */
export async function requirePlacedTablesOf(orm: Orm, base: string, schema: string): Promise<void> {
  const onBase = placedModels(orm).filter((model) => {
    const connection = extractModelDescriptor(model)?.Connection;
    return connection ? orm.Connections.get(connection)?.Options.Name === base : false;
  });
  await requirePlacedTables(orm, onBase, schema);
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
