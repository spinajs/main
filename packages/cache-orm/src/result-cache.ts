import { CACHE_METRICS, CacheConfigError, CacheKeys, CacheService } from '@spinajs/cache';
import type { Cache, CacheMiss } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, LazyInject } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { QueryResultCache } from '@spinajs/orm';
import type { ICompilerOutput, ResultCacheMiss, SelectQueryBuilder } from '@spinajs/orm';
import { isRefusal } from './errors.js';
import { SelectCachePlanner } from './planner.js';
import type { StatementPlan } from './planner.js';
import { RecentBumps } from './recent.js';
import { statementKey } from './statement-key.js';

const isRows = (value: unknown): value is unknown[] => Array.isArray(value);

/** One execution's miss: the ORM hands it the driver's rows, so this package keeps nothing per builder. */
class MissedEntry implements ResultCacheMiss {
  constructor(
    private readonly miss: CacheMiss<unknown[]>,
    private readonly failed: (error: unknown) => void,
  ) {}

  public async store(rows: unknown[]): Promise<void> {
    try {
      // fill() serializes the rows before it first awaits, so the after hooks may change them in place afterwards.
      await this.miss.fill(rows);
    } catch (error) {
      this.failed(error);
    }
  }
}

/**
 * The ORM's result cache port: every select that reaches the driver passes `lookup` after its before hooks. The ORM
 * passes no select inside a transaction; `CachedSelectGuard` counts those and keeps their refusals.
 */
@Injectable(QueryResultCache)
export class OrmQueryResultCache extends QueryResultCache {
  @Autoinject(CacheKeys)
  protected Keys: CacheKeys;

  @Autoinject(SelectCachePlanner)
  protected Planner: SelectCachePlanner;

  @LazyInject(CacheService)
  protected Cache: CacheService | Promise<CacheService>;

  // Starts with the cache service, so it is read only after `await this.Cache`.
  @LazyInject(RecentBumps)
  protected Recent: RecentBumps;

  @Config('cache.orm.replicaGuardMs')
  protected ReplicaGuardMs: number;

  @Logger('cache')
  protected Log: Log;

  public async lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined> {
    let plan: StatementPlan | undefined;
    try {
      plan = this.Planner.plan(query);
    } catch (error) {
      if (isRefusal(error)) throw error;
      this.failed(undefined, 'get', error);
      return undefined;
    }
    if (plan === undefined) return undefined;
    try {
      return await this.read(query, compiled, plan);
    } catch (error) {
      if (error instanceof CacheConfigError) throw error;
      this.failed(plan.cache, 'get', error);
      return undefined;
    }
  }

  protected async read(query: SelectQueryBuilder, compiled: ICompilerOutput, plan: StatementPlan): Promise<unknown[] | ResultCacheMiss | undefined> {
    const cache = (await this.Cache).cache(plan.cache);
    const key = statementKey(this.Keys, String(query.Driver.Options.Name), compiled, await query.Driver.Transactions.sessionSettings());
    const found = await cache.lookup<unknown[]>(key, plan.options);
    if (found.hit) {
      // A copy taken now: the refresh starts after the caller has the rows and may have changed the builder.
      if (found.stale) this.revalidate(cache, query.clone(), key, plan);
      return isRows(found.value) ? found.value : undefined;
    }
    await this.guardReplica(query, plan.options.tags ?? []);
    // lookup() read the tag versions before it answered and the ORM runs the driver only after this resolves, so a bump
    // while the select runs leaves the entry stored from its rows invalid.
    return new MissedEntry(found, (error) => this.failed(plan.cache, 'set', error));
  }

  /** Sends a select to the primary when one of its tags was bumped so recently that a replica may not have the write yet. */
  protected async guardReplica(query: SelectQueryBuilder, tags: readonly string[]): Promise<void> {
    await this.Cache;
    if (this.Recent.within(tags, this.ReplicaGuardMs)) query.onPrimary();
  }

  /** One refresh per key, of the statement as the hooks left it, on the builder's own driver; no hook sees it. */
  protected revalidate(cache: Cache, query: SelectQueryBuilder, key: string, plan: StatementPlan): void {
    const refresh = async (): Promise<unknown[]> => {
      const rows: unknown = await query.Driver.execute(query);
      if (!isRows(rows)) throw new InvalidOperation('cache-orm: a refreshed select answered no rows');
      return rows;
    };
    void cache
      .wrap(key, plan.options, refresh)
      .catch((error: unknown) => this.failed(plan.cache, 'refresh', error));
  }

  /** The statement never fails for a failure of the cache: it is counted and logged. */
  private failed(cache: string | undefined, op: 'get' | 'set' | 'refresh', error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { ...(cache === undefined ? {} : { cache }), layer: 'orm', op });
    this.Log.warn({ cache, op, error }, `cache-orm: ${op} failed; the statement runs as if nothing were cached`);
  }
}
