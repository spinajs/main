import { NewInstance } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { OrmDriver } from './driver.js';
import type { IColumnDescriptor } from './interfaces.js';
import type { LiveForeignKey, LiveIndex } from './introspection.js';

/**
 * Reads the catalog of one connection: the executor of `driver.schema().tableInfo()`, `tableIndexes()`,
 * `tableForeignKeys()` and `foreignKeysEnforced()`, resolved from the driver's container with `[driver]`. An engine
 * registers its subclass over this class; `supportedFeatures()` says which optional reads it answers.
 */
@NewInstance()
export class CatalogReader<D extends OrmDriver = OrmDriver> {
  constructor(protected driver: D) {}

  /** The table's columns; `null` for a missing table, which the declared type does not say. */
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    return await this.driver.tableInfo(name, schema);
  }

  /** The table's indexes, primary key included, sorted by name. */
  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const indexes = await this.driver.tableIndexes?.(name, schema);
    if (indexes === undefined) throw new NotSupported(`driver ${this.driver.constructor.name} cannot read the indexes of a table`);
    return indexes;
  }

  /** The table's foreign keys, one entry per column. */
  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const keys = await this.driver.tableForeignKeys?.(name, schema);
    if (keys === undefined) throw new NotSupported(`driver ${this.driver.constructor.name} cannot read the foreign keys of a table`);
    return keys;
  }

  /** Whether the connection that runs migrations enforces foreign keys. */
  public async foreignKeysEnforced(): Promise<boolean> {
    const enforced = await this.driver.foreignKeysEnforced?.();
    if (enforced === undefined) throw new NotSupported(`driver ${this.driver.constructor.name} cannot tell whether foreign keys are enforced`);
    return enforced;
  }
}
