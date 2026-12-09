import { RawQuery } from './builders/raw.js';
import type { IModelDescriptor, ISelectQueryBuilder } from './interfaces.js';
import { quoterOf } from './quoting.js';
import type { IQueryStatement } from './statements.js';

/**
 * The `@SoftDelete` / `@Archived` columns of a model that its reflected table has: the schema cannot filter on a column
 * it does not expose, and a model whose table info has not loaded yet keeps working.
 */
function visibilityColumns(descriptor: IModelDescriptor): string[] {
  return [descriptor.SoftDelete?.DeletedAt, descriptor.Archived?.ArchivedAt].filter((column): column is string => !!column && !!descriptor.Columns?.some((c) => c.Name === column));
}

function markScope(query: ISelectQueryBuilder, added: IQueryStatement[]): void {
  const statement = query.Statements.at(-1);
  if (statement) {
    statement.Scope = true;
    added.push(statement);
  }
}

/**
 * Adds the read filters of a `@SoftDelete` / `@Archived` model, `DeletedAt IS NULL` and `ArchivedAt IS NULL`, marked
 * `Scope` so that `withDeleted()` / `withArchived()` find them. Returns the statements it added.
 */
export function whereVisible(query: ISelectQueryBuilder, descriptor: IModelDescriptor): IQueryStatement[] {
  const added: IQueryStatement[] = [];
  for (const column of visibilityColumns(descriptor)) {
    query.whereNull(column);
    markScope(query, added);
  }

  return added;
}

/**
 * The same filters for another table of the select, under `alias`: the junction of a many-to-many, whose columns the
 * select's model (the target) does not describe, so a typed `whereNull()` would be checked against the target model.
 * Marked `Scope` so an `orWhere()` of the populate callback cannot capture them. `withDeleted()` / `withArchived()` of
 * the populate callback act on the target query and do not reach them.
 */
export function whereVisibleOn(query: ISelectQueryBuilder, descriptor: IModelDescriptor, alias: string): IQueryStatement[] {
  const q = quoterOf(query);
  const added: IQueryStatement[] = [];
  for (const column of visibilityColumns(descriptor)) {
    query.where(RawQuery.create(`${q.quote(alias)}.${q.quote(column)} IS NULL`));
    markScope(query, added);
  }

  return added;
}
