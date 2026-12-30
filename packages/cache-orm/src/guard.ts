import { CACHE_METRICS } from '@spinajs/cache';
import { Autoinject, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { QueryMethod, QueryMiddleware, QueryResultCache, SelectQueryBuilder, forQueries } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { CacheableModels } from './cacheable-models.js';
import { isRefusal } from './errors.js';
import { SelectCachePlanner } from './planner.js';
import { OrmQueryResultCache } from './result-cache.js';

const nameOf = (type: unknown): string => (typeof type === 'function' && type.name !== '' ? type.name : 'an unnamed class');

/** Looks after a select that wants the cache and will not reach it: in a transaction, or behind another result cache. */
@Injectable(QueryMiddleware, { when: forQueries({ methods: [QueryMethod.SELECT] }) })
export class CachedSelectGuard extends QueryMiddleware {
  // Last: the statement must hold every filter (authz scopes at 95 and 100) when its reads are described.
  public order = Number.MAX_SAFE_INTEGER;

  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Autoinject(SelectCachePlanner)
  protected Planner: SelectCachePlanner;

  @Logger('cache')
  protected Log: Log;

  public beforeQueryExecution(query: QueryBuilder): void {
    if (!(query instanceof SelectQueryBuilder)) return;
    const asked = query.Context.cache !== undefined;
    if (asked || this.Models.of(query.Model)?.ttl !== undefined) this.checkPort(query.Container);
    if (asked && query.Driver.Transactions.InScope !== undefined) this.skipInTransaction(query);
  }

  /** The ORM consults no result cache in a transaction: here the refusals still throw and the skip is counted. */
  private skipInTransaction(query: SelectQueryBuilder): void {
    try {
      const plan = this.Planner.plan(query);
      if (plan !== undefined) this.Planner.skipped(plan.cache, 'transaction');
    } catch (error) {
      if (isRefusal(error)) throw error;
      Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'get' });
      this.Log.warn({ op: 'get', error }, 'cache-orm: get failed; the statement runs as if nothing were cached');
    }
  }

  /** The ORM looks its result cache up with get(), which a class registered after the boot leaves empty. */
  private checkPort(container: IContainer): void {
    const port: unknown = container.get<QueryResultCache>(QueryResultCache);
    if (port instanceof OrmQueryResultCache) return;
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'port' });
    const hidden = port === null || port === undefined;
    const name = nameOf(hidden ? container.getRegisteredTypes(QueryResultCache).at(-1) : port.constructor);
    const message = hidden
      ? `cache-orm: ${name} was registered as QueryResultCache after the Orm booted and hides the result cache it resolved, so every .cache() and every row lookup of a @Cacheable model runs uncached. Register one QueryResultCache, before the Orm boots`
      : `cache-orm: the ORM's result cache is ${name}, not OrmQueryResultCache, so .cache() and the row lookups of @Cacheable models run without @spinajs/cache-orm`;
    this.Log.warnOnce(`cache-orm:port:${name}`, { op: 'port', name }, message);
  }
}
