import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';

/** Unique keys of one connection's tables: executes the `dropUnique()` of an `alterTable()`. */
@NewInstance()
export abstract class TableKeyOperations {
  constructor(protected driver: OrmDriver) {}

  /** Drops every unique key over exactly `columns`, in that order, except the primary key and partial indexes; refused when there is none. */
  public abstract dropUnique(table: string, columns: readonly string[]): Promise<void>;
}
