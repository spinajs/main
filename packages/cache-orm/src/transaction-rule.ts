import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { CacheOpaqueStatement, CacheUnlistedModel, CacheUntrackedTable } from './errors.js';
import { cacheFailed, cacheSkipped } from './log.js';
import { planStatement } from './result-cache.js';

/** Inside a transaction the ORM consults no result cache: here the refusals still throw and the skip is counted. */
class CacheTransactionRule extends QueryMiddleware {
  // Last: the statement must hold every filter (authz scopes at 95 and 100) when its reads are described.
  public order = Number.MAX_SAFE_INTEGER;

  public beforeQueryExecution(query: QueryBuilder): void {
    if (!(query instanceof SelectQueryBuilder) || query.Driver.Transactions.Current === undefined) return;
    try {
      const plan = planStatement(query);
      if (plan !== undefined) cacheSkipped(plan.cache, 'transaction');
    } catch (error) {
      if (error instanceof CacheOpaqueStatement || error instanceof CacheUntrackedTable || error instanceof CacheUnlistedModel) throw error;
      cacheFailed(undefined, 'get', error);
    }
  }
}

export const cacheTransactionRule = new CacheTransactionRule();
