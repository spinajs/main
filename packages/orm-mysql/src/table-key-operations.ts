import { TableKeyOperations } from '@spinajs/orm';
import type { MySqlOrmDriver } from './index.js';

/** MySQL has no partial indexes, and its DDL commits on its own, so there is no transaction to open. */
export class MySqlTableKeyOperations extends TableKeyOperations {
  protected declare driver: MySqlOrmDriver;

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    for (const key of await this.uniqueKeysOver(table, columns)) {
      await this.driver.index().table(table).name(key.name).drop();
    }
  }
}
