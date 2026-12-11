import { InvalidOperation } from '@spinajs/exceptions';
import { DeleteQueryBuilder, InsertQueryBuilder, QueryMethod, SelectQueryBuilder, TruncateTableQueryBuilder, UpdateQueryBuilder, extractModelDescriptor } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';

import { TenantModels, nameOf } from './tenant-models.js';
import type { TenantModelEntry } from './tenant-models.js';

export interface TenantTarget {
  readonly entry: TenantModelEntry;
  /** The builder carries the tenant model and reads its table. */
  readonly owned: boolean;
  /** The model whose columns describe the table: the builder's own, or for a builder without one, the class that maps the table. */
  readonly model: object;
}

/** The query methods of the builders `isStatement()` accepts. */
export const STATEMENT_METHODS = [QueryMethod.SELECT, QueryMethod.INSERT, QueryMethod.UPDATE, QueryMethod.DELETE, QueryMethod.TRUNCATE];

/** The statements a tenant scope applies to; schema builders other than truncate are not among them. */
export function isStatement(query: QueryBuilder): boolean {
  return query instanceof SelectQueryBuilder || query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder || query instanceof InsertQueryBuilder || query instanceof TruncateTableQueryBuilder;
}

export function verbOf(query: QueryBuilder): string {
  if (query instanceof InsertQueryBuilder) return 'insert';
  if (query instanceof UpdateQueryBuilder) return 'update';
  if (query instanceof DeleteQueryBuilder) return 'delete';
  return query instanceof TruncateTableQueryBuilder ? 'truncate' : 'select';
}

/** The tenant model a statement touches: through its own model, or through the table it reads, in any letter case. */
export function targetOf(query: QueryBuilder): TenantTarget | undefined {
  const table: unknown = query.Table;
  const name = typeof table === 'string' ? table.toLowerCase() : undefined;
  const model = query.Model;
  const owned = name !== undefined && extractModelDescriptor(model)?.TableName.toLowerCase() === name;
  const models = query.Container.resolve(TenantModels);
  const byModel = models.of(model);
  if (byModel !== undefined && model !== undefined) return { entry: byModel, owned, model };
  // A model that is no tenant model is refused on a tenant table too: it reads every tenant's rows.
  const byTable = name === undefined ? undefined : models.ofTable(name);
  return byTable === undefined ? undefined : { entry: byTable.entry, owned: false, model: byTable.model };
}

export function statementName(query: QueryBuilder, entry: TenantModelEntry): string {
  return `${verbOf(query)} on tenant table ${entry.table} of ${nameOf(entry.model)}`;
}

/** A table without the column cannot be filtered, so the statement is refused instead of run. */
export function requireColumn(model: unknown, entry: TenantModelEntry): void {
  const columns = extractModelDescriptor(model)?.Columns ?? [];
  if (!columns.some((column) => column.Name === entry.column)) {
    throw new InvalidOperation(`tenancy-orm: table ${entry.table} of tenant model ${nameOf(entry.model)} has no column ${entry.column}; declare the property on the model and run the migration that adds it`);
  }
}
