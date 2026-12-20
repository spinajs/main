import { OrmException, TableKeyOperations } from '@spinajs/orm';
import type { MySqlOrmDriver } from './index.js';

/** MySQL has no partial indexes, and its DDL commits on its own, so there is no transaction to open. */
export class MySqlTableKeyOperations extends TableKeyOperations {
  protected declare driver: MySqlOrmDriver;

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    const keys = (await this.driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]));
    if (keys.length === 0) {
      throw new OrmException(`table ${table} has no unique key over (${columns.join(', ')})`);
    }

    for (const key of keys) {
      await this.driver.index().table(table).name(key.name).drop();
    }
  }
}
