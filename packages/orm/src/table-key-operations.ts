import { NewInstance } from '@spinajs/di';
import type { OrmDriver } from './driver.js';
import { OrmException } from './exceptions.js';
import type { LiveIndex } from './introspection.js';

/** Unique keys of one connection's tables: executes the `dropUnique()` of an `alterTable()`. */
@NewInstance()
export abstract class TableKeyOperations {
  constructor(protected driver: OrmDriver) {}

  /** Drops every unique key over exactly `columns`, in that order, except the primary key and partial indexes; refused when there is none. */
  public abstract dropUnique(table: string, columns: readonly string[]): Promise<void>;

  /** The unique keys `dropUnique()` drops; throws when there is none. `partial` holds the names of the table's partial indexes. */
  protected async uniqueKeysOver(table: string, columns: readonly string[], partial?: ReadonlySet<string>): Promise<LiveIndex[]> {
    const indexes = await this.driver.schema().tableIndexes(table);
    const keys = indexes.filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]) && !partial?.has(i.name));
    if (keys.length === 0) {
      throw new OrmException(`table ${table} has no unique key over (${columns.join(', ')})`);
    }

    return keys;
  }
}
