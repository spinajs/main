import type { ISelectQueryBuilder } from '../interfaces.js';
import type { IQueryStatement } from '../statements.js';
import type { SelectQueryBuilder } from './select.js';

type SelectParts = Pick<ISelectQueryBuilder, 'Statements' | 'JoinStatements' | 'getColumns' | 'Relations'>;

/** Where a select can hold a sub-query: its conditions, joins and columns, and those of the to-one populates that still wait to be folded into it. */
export function selectStatements(query: SelectParts): IQueryStatement[] {
  const pending = query.Relations.flatMap((relation) => {
    const waiting = relation.pendingQuery?.();
    return waiting === undefined ? [] : selectStatements(waiting);
  });

  return [...query.Statements, ...query.JoinStatements, ...query.getColumns(), ...pending];
}

/** The selects `statements` compile into their SQL as sub-queries, not those nested inside these selects. */
export function embeddedIn(statements: readonly IQueryStatement[], found: SelectQueryBuilder[] = []): SelectQueryBuilder[] {
  for (const statement of statements) {
    if (statement.SubQuery !== undefined) {
      found.push(statement.SubQuery);
    }

    const nested = statement.nested?.();
    if (nested !== undefined) {
      embeddedIn(nested, found);
    }
  }

  return found;
}
