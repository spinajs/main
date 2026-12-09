import type { IModelDescriptor, ISelectQueryBuilder } from './interfaces.js';
import type { IQueryStatement } from './statements.js';

/**
 * Adds the read filters of a `@SoftDelete` / `@Archived` model, `DeletedAt IS NULL` and `ArchivedAt IS NULL`, marked
 * `Scope` so that `withDeleted()` / `withArchived()` find them. Returns the statements it added.
 *
 * A filter is added only when its column is in the model's reflected columns: the schema cannot filter on a column it
 * does not expose, and a model whose table info has not loaded yet keeps working.
 */
export function whereVisible(query: ISelectQueryBuilder, descriptor: IModelDescriptor): IQueryStatement[] {
  const added: IQueryStatement[] = [];
  for (const column of [descriptor.SoftDelete?.DeletedAt, descriptor.Archived?.ArchivedAt]) {
    if (!column || !descriptor.Columns?.some((c) => c.Name === column)) {
      continue;
    }

    query.whereNull(column);
    const statement = query.Statements.at(-1);
    if (statement) {
      statement.Scope = true;
      added.push(statement);
    }
  }

  return added;
}
