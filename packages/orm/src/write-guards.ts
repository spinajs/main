import type { IQueryMiddleware } from './interfaces.js';
import type { ModelBase } from './model.js';
import { refuseTargetWithoutKey } from './relation-keys.js';

/** First of all middlewares: no before or after hook of a tenant scope, access filter, capture or log sees a refused write. */
export const RELATION_KEY_GUARD_ORDER = -1000;

/** Puts the listed columns of each row back to what they hold now. */
export function columnRestore(rows: readonly object[], columns: readonly string[]): () => void {
  const saved = rows.flatMap((row) => columns.map((column): [object, string, unknown] => [row, column, Reflect.get(row, column)]));
  return () => saved.forEach(([row, column, value]) => Reflect.set(row, column, value));
}

/**
 * Attaches the belongs-to key check of a model write to its statement. It runs right before the statement, so a write
 * that sends nothing is never refused. `restore` undoes what the write method changed on the models before the
 * statement, so a refused write leaves them as they were.
 */
export function guardRelationKeys(query: { attachMiddleware(middleware: IQueryMiddleware): unknown }, models: readonly ModelBase[], write: 'insert' | 'update', restore?: () => void): void {
  if (models.length === 0) {
    return;
  }

  query.attachMiddleware({
    order: RELATION_KEY_GUARD_ORDER,
    beforeQueryExecution: () => {
      try {
        models.forEach((model) => refuseTargetWithoutKey(model, write));
      } catch (err) {
        restore?.();
        throw err;
      }
    },
  });
}
