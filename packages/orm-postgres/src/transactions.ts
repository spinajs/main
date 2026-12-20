import { IdentifierQuoter, Transactions } from '@spinajs/orm';

export class PostgresTransactions extends Transactions {
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`LOCK TABLE ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} IN SHARE MODE`);
  }
}
