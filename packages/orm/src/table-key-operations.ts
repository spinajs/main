import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';

/**
 * Unique keys of one connection's tables: executes the `dropUnique()` of an `alterTable()`. The transaction lives here too: on an engine that drops a key by rebuilding the
 * table, the rebuild needs foreign keys handled around it.
 */
@NewInstance()
export abstract class TableKeyOperations {
  constructor(protected driver: OrmDriver) {}

  /** Drops every unique key over exactly `columns`, in that order, except the primary key and partial indexes; refused when there is none. */
  public abstract dropUnique(table: string, columns: readonly string[]): Promise<void>;

  /** A transaction in which a schema change may rebuild a table other tables reference. */
  public schemaChangeTransaction<R>(run: () => Promise<R>): Promise<R> {
    return this.driver.transaction(() => run());
  }
}
