import type { IQueryMiddleware } from './interfaces.js';
import type { ModelBase } from './model.js';
import { refuseTargetWithoutKey } from './relation-keys.js';

/** First of all middlewares: no `beforeQueryExecution` or `afterQueryExecution` of a tenant scope, access filter, capture or log sees a refused write. */
export const RELATION_KEY_GUARD_ORDER = -1000;

/** Puts the listed columns of each row back to what they hold now; a column a row lacks now is removed again. */
export function columnRestore(rows: readonly object[], columns: readonly string[]): () => void {
  const saved = rows.flatMap((row) => columns.map((column): [object, string, boolean, unknown] => [row, column, column in row, Reflect.get(row, column)]));
  return () => saved.forEach(([row, column, present, value]) => (present ? Reflect.set(row, column, value) : Reflect.deleteProperty(row, column)));
}

/**
 * Checks the belongs-to keys of a model write when its statement's values were built, and refuses the write right
 * before the statement runs, so a write that sends nothing is never refused. `restore` undoes what the write method
 * changed on the models before the statement, so a refused write leaves them as they were.
 */
export function guardRelationKeys(query: { attachMiddleware(middleware: IQueryMiddleware): unknown }, models: readonly ModelBase[], write: 'insert' | 'update', restore?: () => void): void {
  // Judged now, against the values the statement carries: a target keyed before it runs is not in them.
  let refusal: Error | undefined;
  try {
    models.forEach((model) => refuseTargetWithoutKey(model, write));
  } catch (err) {
    if (!(err instanceof Error)) {
      throw err;
    }
    refusal = err;
  }
  if (refusal === undefined) {
    return;
  }

  query.attachMiddleware({
    order: RELATION_KEY_GUARD_ORDER,
    beforeQueryExecution: () => {
      restore?.();
      throw refusal;
    },
  });
}
