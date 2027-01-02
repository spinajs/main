import { IdentifierQuoter, Transactions } from '@spinajs/orm';

export class PostgresTransactions extends Transactions {
  // SHARE would keep writers off too, but two sessions can hold it, and each then waits for the other when it writes.
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`LOCK TABLE ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} IN SHARE ROW EXCLUSIVE MODE`);
  }

  public async limitLockWait(seconds: number): Promise<void> {
    this.assertInTransaction('limitLockWait');
    await this.driver.schema().raw(`SET LOCAL lock_timeout = '${Math.ceil(seconds * 1000)}ms'`);
  }
}
