import { NotSupported } from '@spinajs/exceptions';
import { IdentifierQuoter, OrmException, QueryContext, Transactions } from '@spinajs/orm';
import type { SqliteOrmDriver } from './index.js';

interface IForeignKeyCheckRow {
  table: string;
  rowid: number | null;
  parent: string;
}

function isForeignKeyCheckRow(row: unknown): row is IForeignKeyCheckRow {
  return typeof row === 'object' && row !== null && 'table' in row && typeof row.table === 'string' && 'parent' in row && typeof row.parent === 'string';
}

export class SqliteTransactions extends Transactions<SqliteOrmDriver> {
  // A write statement takes the database's RESERVED lock, which keeps every other writer out until the transaction ends.
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`DELETE FROM ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} WHERE 0`);
  }

  /** `PRAGMA foreign_keys` is ignored inside a transaction: enforcement is turned off around the change, and the keys are checked before the commit. */
  public async schemaChange<R>(run: () => Promise<R>): Promise<R> {
    const enforced = await this.driver.foreignKeysEnforced();
    if (this.Current !== undefined) {
      if (enforced) {
        throw new NotSupported('sqlite turns foreign keys off only outside a transaction: run the schema change outside one (a migration with transaction = false)');
      }
      return this.driver.transaction(() => run());
    }

    if (!enforced) return this.driver.transaction(() => run());

    return this.driver.transactionWithoutForeignKeys(async () => {
      const result = await run();
      const check: unknown = await this.driver.executeOnDb('PRAGMA foreign_key_check', [], QueryContext.Select);
      const broken = Array.isArray(check) ? check.filter(isForeignKeyCheckRow) : [];
      if (broken.length > 0) {
        const first = broken
          .slice(0, 3)
          .map((r) => `${r.table} row ${r.rowid ?? '?'} (parent ${r.parent})`)
          .join(', ');
        throw new OrmException(`sqlite schema change leaves ${broken.length} row(s) without their parent: ${first}`);
      }
      return result;
    });
  }
}
