import { OrmException, TableKeyOperations } from '@spinajs/orm';
import type { PostgresOrmDriver } from './index.js';
import { pgEscapeIdentifier } from './statements.js';

const PARTIAL_INDEXES = 'SELECT c.relname AS name FROM pg_catalog.pg_index ix JOIN pg_catalog.pg_class c ON c.oid = ix.indexrelid WHERE ix.indrelid = to_regclass(quote_ident(?)) AND ix.indpred IS NOT NULL';
const UNIQUE_CONSTRAINT = "SELECT 1 AS found FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass(quote_ident(?)) AND conname = ? AND contype = 'u'";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function namesOf(rows: unknown): string[] {
  return Array.isArray(rows) ? rows.flatMap((row: unknown) => (isRecord(row) && typeof row.name === 'string' ? [row.name] : [])) : [];
}

/** PostgreSQL and PGlite. */
export class PostgresTableKeyOperations extends TableKeyOperations {
  protected declare driver: PostgresOrmDriver;

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const partial = new Set(namesOf(await tx.schema().raw(PARTIAL_INDEXES, [table])));
      const keys = (await this.driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]) && !partial.has(i.name));
      if (keys.length === 0) {
        throw new OrmException(`table ${table} has no unique key over (${columns.join(', ')})`);
      }

      for (const key of keys) {
        const constraint: unknown = await tx.schema().raw(UNIQUE_CONSTRAINT, [table, key.name]);
        // The index behind a constraint cannot be dropped on its own.
        if (Array.isArray(constraint) && constraint.length > 0) {
          await tx.schema().raw(`ALTER TABLE ${pgEscapeIdentifier(table)} DROP CONSTRAINT ${pgEscapeIdentifier(key.name)}`);
        } else {
          await tx.index().table(table).name(key.name).drop();
        }
      }
    });
  }
}
