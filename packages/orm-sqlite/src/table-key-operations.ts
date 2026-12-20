import { IdentifierQuoter, OrmException, QueryContext, TableKeyOperations } from '@spinajs/orm';
import type { SqliteOrmDriver } from './index.js';
import { withoutUnique } from './rebuild.js';

interface IIndexListRow {
  name: string;
  origin: string;
  partial: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isIndexListRow(row: unknown): row is IIndexListRow {
  return isRecord(row) && typeof row.name === 'string' && typeof row.origin === 'string' && typeof row.partial === 'number';
}

/**
 * A column or table `UNIQUE` (origin `u`) has no index SQLite lets you drop: the table is rebuilt without the clause.
 * A rebuild drops the old table, which with foreign keys enforced deletes or rejects the rows that reference it, and
 * `PRAGMA foreign_keys` is ignored inside a transaction: `Transactions.schemaChange()` turns enforcement off around it.
 */
export class SqliteTableKeyOperations extends TableKeyOperations {
  protected declare driver: SqliteOrmDriver;

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    const quoted = this.driver.Container.resolve(IdentifierQuoter).quote(table);

    await this.driver.transaction(async () => {
      const list: unknown = await this.driver.executeOnDb(`PRAGMA index_list(${quoted})`, [], QueryContext.Select);
      const listed = Array.isArray(list) ? list.filter(isIndexListRow) : [];
      const partial = new Set(listed.filter((i) => i.partial === 1).map((i) => i.name));
      const origin = new Map(listed.map((i) => [i.name, i.origin]));

      const keys = (await this.driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]) && !partial.has(i.name));
      if (keys.length === 0) {
        throw new OrmException(`table ${table} has no unique key over (${columns.join(', ')})`);
      }

      for (const key of keys.filter((k) => origin.get(k.name) !== 'u')) {
        await this.driver.index().table(table).name(key.name).drop();
      }
      if (keys.some((k) => origin.get(k.name) === 'u')) {
        await this.driver.rebuildTable(table, (body) => {
          const rebuilt = withoutUnique(body, columns);
          if (rebuilt === undefined) {
            throw new OrmException(`sqlite cannot find the UNIQUE over (${columns.join(', ')}) in the definition of ${table}`);
          }
          return rebuilt;
        });
      }
    });
  }
}
