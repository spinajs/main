import { IdentifierQuoter, Transactions } from '@spinajs/orm';
import type { SqliteOrmDriver } from './index.js';

export class SqliteTransactions extends Transactions<SqliteOrmDriver> {
  // A write statement takes the database's RESERVED lock, which keeps every other writer out until the transaction ends.
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`DELETE FROM ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} WHERE 0`);
  }
}
