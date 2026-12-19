import { IdentifierQuoter, Transactions } from '@spinajs/orm';

export class MsSqlTransactions extends Transactions {
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`SELECT COUNT(*) FROM ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} WITH (TABLOCK, HOLDLOCK)`);
  }
}
