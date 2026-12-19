import { OrmException, TableKeyOperations } from '@spinajs/orm';
import type { MsSqlOrmDriver } from './index.js';
import { msSqlEscapeIdentifier } from './statements.js';

const FILTERED_INDEXES = "SELECT i.name AS name FROM sys.indexes i WHERE i.object_id = OBJECT_ID(QUOTENAME(?) + '.' + QUOTENAME(?)) AND i.has_filter = 1";
const UNIQUE_CONSTRAINT = "SELECT 1 AS found FROM sys.key_constraints WHERE name = ? AND parent_object_id = OBJECT_ID(QUOTENAME(?) + '.' + QUOTENAME(?)) AND type = 'UQ'";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function namesOf(rows: unknown): string[] {
  return Array.isArray(rows) ? rows.flatMap((row: unknown) => (isRecord(row) && typeof row.name === 'string' ? [row.name] : [])) : [];
}

export class MsSqlTableKeyOperations extends TableKeyOperations {
  protected declare driver: MsSqlOrmDriver;

  public async dropUnique(table: string, columns: readonly string[]): Promise<void> {
    const schema = this.driver.tableSchemaName();

    await this.driver.transaction(async (tx) => {
      const filtered = new Set(namesOf(await tx.schema().raw(FILTERED_INDEXES, [schema, table])));
      const keys = (await this.driver.schema().tableIndexes(table)).filter((i) => i.unique && !i.primary && i.inexact !== true && i.columns.length === columns.length && i.columns.every((c, n) => c === columns[n]) && !filtered.has(i.name));
      if (keys.length === 0) {
        throw new OrmException(`table ${table} has no unique key over (${columns.join(', ')})`);
      }

      // Named in the schema the keys were read from: an unqualified name resolves in the login's default schema.
      const target = `${msSqlEscapeIdentifier(schema)}.${msSqlEscapeIdentifier(table)}`;
      for (const key of keys) {
        const constraint: unknown = await tx.schema().raw(UNIQUE_CONSTRAINT, [key.name, schema, table]);
        // The index behind a constraint cannot be dropped on its own.
        if (Array.isArray(constraint) && constraint.length > 0) {
          await tx.schema().raw(`ALTER TABLE ${target} DROP CONSTRAINT ${msSqlEscapeIdentifier(key.name)}`);
        } else {
          await tx.schema().raw(`DROP INDEX ${msSqlEscapeIdentifier(key.name)} ON ${target}`);
        }
      }
    });
  }
}
