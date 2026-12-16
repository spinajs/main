import { NotSupported } from '@spinajs/exceptions';
import { IdentifierQuoter, OrmException, QueryContext, TableKeyOperations } from '@spinajs/orm';
import type { SqliteOrmDriver } from './index.js';
import { withoutUnique } from './rebuild.js';

interface IIndexListRow {
  name: string;
  origin: string;
  partial: number;
}

interface IForeignKeyCheckRow {
  table: string;
  rowid: number | null;
  parent: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isIndexListRow(row: unknown): row is IIndexListRow {
  return isRecord(row) && typeof row.name === 'string' && typeof row.origin === 'string' && typeof row.partial === 'number';
}

function isForeignKeyCheckRow(row: unknown): row is IForeignKeyCheckRow {
  return isRecord(row) && typeof row.table === 'string' && typeof row.parent === 'string';
}

/**
 * A column or table `UNIQUE` (origin `u`) has no index SQLite lets you drop: the table is rebuilt without the clause.
 * A rebuild drops the old table, which with foreign keys enforced deletes or rejects the rows that reference it, and
 * `PRAGMA foreign_keys` is ignored inside a transaction: `schemaChangeTransaction()` turns enforcement off around it.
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

      const keys = (await this.driver.tableIndexes(table)).filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]) && !partial.has(i.name));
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

  public async schemaChangeTransaction<R>(run: () => Promise<R>): Promise<R> {
    const enforced = await this.driver.foreignKeysEnforced();
    if (this.driver.CurrentTransaction !== undefined) {
      if (enforced) {
        throw new NotSupported('sqlite turns foreign keys off only outside a transaction: run the schema change outside one (a migration with transaction = false)');
      }
      return this.driver.transaction(() => run());
    }

    if (enforced) {
      await this.driver.executeOnDb('PRAGMA foreign_keys = OFF', [], QueryContext.Schema);
      // SQLite ignores the pragma while its one handle is inside a transaction someone else opened.
      if (await this.driver.foreignKeysEnforced()) {
        throw new NotSupported('sqlite could not turn foreign keys off: another transaction is open on the connection');
      }
    }

    try {
      return await this.driver.transaction(async () => {
        const result = await run();
        if (enforced) {
          const check: unknown = await this.driver.executeOnDb('PRAGMA foreign_key_check', [], QueryContext.Select);
          const broken = Array.isArray(check) ? check.filter(isForeignKeyCheckRow) : [];
          if (broken.length > 0) {
            const first = broken
              .slice(0, 3)
              .map((r) => `${r.table} row ${r.rowid ?? '?'} (parent ${r.parent})`)
              .join(', ');
            throw new OrmException(`sqlite schema change leaves ${broken.length} row(s) without their parent: ${first}`);
          }
        }
        return result;
      });
    } finally {
      if (enforced) {
        await this.driver.executeOnDb('PRAGMA foreign_keys = ON', [], QueryContext.Schema);
      }
    }
  }
}
