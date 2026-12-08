import type { SelectQueryBuilder } from './builders/select.js';
import type { ICompilerOutput } from './interfaces.js';

/** A miss whose rows the cache wants: the ORM runs the driver and hands it the rows, within the same execution. */
export interface ResultCacheMiss {
  /**
   * Called when the driver answered rows, before every `afterQueryExecution` hook, with the array the caller then gets.
   * Once it resolves, the after hooks and hydration change `rows` in place: keep a copy, not the array.
   */
  store(rows: unknown[]): Promise<void>;
}

/**
 * The port a query result cache implements. Register one implementation with `@Injectable(QueryResultCache)` before
 * the Orm boots: the Orm resolves it as the last step of its boot, synchronously. A class registered for it later is
 * never consulted and hides the resolved one, so every select runs uncached. With none registered no select consults
 * anything.
 *
 * Every select that reaches the driver is passed to it, except a stream, a locking read, a select that called
 * `onPrimary()`, a select inside a transaction and a select of a migration step.
 */
export abstract class QueryResultCache {
  /**
   * Called after every `beforeQueryExecution` hook, with the statement the driver will run: rows on a hit (an empty
   * array is a hit); a `ResultCacheMiss` to let the driver run and receive its rows; `undefined` to let the driver run
   * and keep nothing. A throw aborts the statement. May call `query.onPrimary()`; must not change the statement
   * otherwise. The after hooks and hydration change the rows of a hit in place: answer with a copy made for this call,
   * never with the array or the row objects the cache keeps.
   */
  public abstract lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined>;
}
