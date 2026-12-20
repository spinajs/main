import type { SqlDialectProfile } from '@spinajs/manifest';
import type { OrmDriver } from '../driver.js';
import type { IColumnDescriptor } from '../interfaces.js';
import { sqlDialectOf } from '../sql-dialect.js';
import type { LiveExtras } from './types.js';

export interface LiveSchema {
  columns: Map<string, IColumnDescriptor[]>;
  extras: LiveExtras;
  dialect: SqlDialectProfile | undefined;
  /** Undefined when the driver cannot tell (`supportedFeatures().foreignKeyEnforcement`). */
  foreignKeysEnforced?: boolean;
}

/** What `driver` reports for `tables`; a table it does not find is left out of `columns`. */
export async function introspectSchema(driver: OrmDriver, tables: readonly string[]): Promise<LiveSchema> {
  const columns = new Map<string, IColumnDescriptor[]>();
  const extras: LiveExtras = new Map();
  const schema = driver.Options.Database;
  const features = driver.supportedFeatures();
  // spinajs-orm-ignore ORM102: the driver reads the schema of one table per call; a one-off CLI diff, no batch API to use
  for (const name of tables) {
    // drivers answer null for a missing table, whatever the signature says
    const found = (await driver.schema().tableInfo(name, schema)) as IColumnDescriptor[] | null;
    if (!found) continue;
    columns.set(name, found);
    const probe = driver.select<unknown[]>().from(name);
    if (schema) probe.database(schema);
    const rows = await probe.take(1);
    extras.set(name, {
      indexes: features.tableIndexes === true ? await driver.schema().tableIndexes(name, schema) : undefined,
      foreignKeys: features.tableForeignKeys === true ? await driver.schema().tableForeignKeys(name, schema) : undefined,
      hasRows: rows.length > 0,
    });
  }
  const foreignKeysEnforced = features.foreignKeyEnforcement === true ? await driver.schema().foreignKeysEnforced() : undefined;
  return { columns, extras, dialect: sqlDialectOf(driver.constructor as abstract new (...args: never[]) => unknown), foreignKeysEnforced };
}
