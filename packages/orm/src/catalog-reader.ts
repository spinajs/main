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
  public tableInfo(_name: string, _schema?: string): Promise<IColumnDescriptor[]> {
    return Promise.reject(new NotSupported(`driver ${this.driver.constructor.name} cannot read the columns of a table`));
  }

  /** The table's indexes, primary key included, sorted by name. */
  public tableIndexes(_name: string, _schema?: string): Promise<LiveIndex[]> {
    return Promise.reject(new NotSupported(`driver ${this.driver.constructor.name} cannot read the indexes of a table`));
  }

  /** The table's foreign keys, one entry per column. */
  public tableForeignKeys(_name: string, _schema?: string): Promise<LiveForeignKey[]> {
    return Promise.reject(new NotSupported(`driver ${this.driver.constructor.name} cannot read the foreign keys of a table`));
  }

  /** Whether the connection that runs migrations enforces foreign keys. */
  public foreignKeysEnforced(): Promise<boolean> {
    return Promise.reject(new NotSupported(`driver ${this.driver.constructor.name} cannot tell whether foreign keys are enforced`));
  }
}
