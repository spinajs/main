import { SelectQueryBuilder } from './builders/select.js';

/**
 * The select whose `populate()` created the relation `query` runs for, or `undefined` for a select nobody populated from.
 * A populate nested in a to-one populate answers that relation's query first; walk it to the top.
 */
export function populatedFrom(query: SelectQueryBuilder): SelectQueryBuilder | undefined {
  const source = query.Owner?.SourceQuery;
  return source instanceof SelectQueryBuilder ? source : undefined;
}
