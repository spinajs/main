import { IdentifierQuoter, Transactions } from '@spinajs/orm';

export class MySqlTransactions extends Transactions {
  /**
   * `LOCK TABLES` would commit the open transaction, so this is a locking read of every row: its next-key
   * locks keep writers out until commit under REPEATABLE READ (the InnoDB default). Exclusive, because
   * InnoDB may count through a secondary index and puts shared locks on that index only, where an update
   * of an unindexed column never looks; exclusive locks also reach the clustered records. Plain reads are
   * not locking reads and go on.
   */
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`SELECT COUNT(*) FROM ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} FOR UPDATE`);
  }
}
