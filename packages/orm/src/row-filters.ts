import type { Constructor } from '@spinajs/di';
import { extractModelDescriptor } from './descriptor.js';
import type { ModelBase } from './model.js';
import { WhereStatement } from './statements.js';
import type { IQueryStatement } from './statements.js';

/**
 * Whether a where statement says which rows exist at all, so it confines every level of a recursive walk and every
 * sub-query that stands beside the query: a condition a middleware marked as a row filter, and the filter createQuery
 * adds for a `@SoftDelete` or `@Archived` model, the one `withDeleted()` / `withArchived()` remove. A caller's where
 * picks rows and gives false.
 */
export function confinesEveryLevel(statement: IQueryStatement, model: Constructor<ModelBase> | undefined): boolean {
  if (statement.RowFilter === true) return true;
  if (statement.Scope !== true || !(statement instanceof WhereStatement) || model === undefined) {
    return false;
  }

  const descriptor = extractModelDescriptor(model);
  return [descriptor?.SoftDelete?.DeletedAt, descriptor?.Archived?.ArchivedAt].some((column) => column !== undefined && column !== '' && statement.Column === column);
}
