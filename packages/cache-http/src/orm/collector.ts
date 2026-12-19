import { AsyncLocalStorage } from 'node:async_hooks';
import { CacheService } from '@spinajs/cache';
import { CacheableModels, OrmQueryResultCache, cacheOrmSettings, describeReads, recentBumps } from '@spinajs/cache-orm';
import { DI, Injectable } from '@spinajs/di';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { Orm, QueryContext, QueryMiddleware, QueryResultCache } from '@spinajs/orm';
import type { ICompilerOutput, QueryBuilder, ResultCacheMiss, SelectQueryBuilder } from '@spinajs/orm';
import type { CollectedRead, ResponseReads } from '../reads.js';

const UNCOMMITTED: CollectedRead = { tags: [], untracked: [], opaque: false, principalScoped: false, uncommitted: true };

/** The reads of the request whose action issued this statement, through the action's AsyncLocalStorage. */
function collectingReads(): ResponseReads | undefined {
  return DI.get<AsyncLocalStorage<IActionLocalStoregeContext>>(AsyncLocalStorage)?.getStore()?.responseReads;
}

function describe(query: SelectQueryBuilder): CollectedRead {
  const models = query.Container.resolve(CacheableModels);
  const set = describeReads(models, query);
  const found = models.readTags(set.tables);
  return {
    tags: found.tags,
    untracked: found.untracked,
    opaque: set.opaque,
    principalScoped: query.Context.principalScopes !== undefined,
    // the ORM consults no result cache inside a transaction: UnseenReadGuard records those selects
    uncommitted: false,
  };
}

/** The ORM result cache of `@spinajs/cache-orm` that also tells a collecting response what each select reads, before it runs. */
@Injectable(QueryResultCache)
export class ResponseReadCollector extends OrmQueryResultCache {
  public override async lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined> {
    const reads = collectingReads();
    if (reads !== undefined) await this.collect(reads, query);
    return super.lookup(query, compiled);
  }

  private async collect(reads: ResponseReads, query: SelectQueryBuilder): Promise<void> {
    let read: CollectedRead;
    try {
      read = describe(query);
    } catch {
      reads.fail();
      return;
    }
    // the versions are read before the rows: a write committed after them leaves the kept reply invalid, never stale
    await reads.record(read);
    recentBumps.watch(await DI.resolve(CacheService));
    // a lagging replica would answer rows older than the versions just read
    if (recentBumps.within(read.tags, cacheOrmSettings().replicaGuardMs)) query.onPrimary();
  }
}

/** Counts the selects of a collecting request, so one that never reaches the result cache keeps nothing. */
@Injectable(QueryMiddleware)
export class UnseenReadGuard extends QueryMiddleware {
  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    if (query.QueryContext !== QueryContext.Select) return;
    const reads = collectingReads();
    if (reads === undefined) return;
    reads.selectStarted();
    // Its rows may be the transaction's own uncommitted writes or, under snapshot isolation, older than versions read
    // before it. `Transactions.InScope` is the test the ORM skips its result cache by.
    if (query.Driver.Transactions.InScope !== undefined) await reads.record(UNCOMMITTED);
  }

  // After the hooks, so the scopes of a principal filter and of an embedded select are set, also on a select that
  // skipped the result cache. Not through record(): that would count it as described and hide an unseen select.
  public afterQueryExecution(query: QueryBuilder): void {
    if (query.QueryContext !== QueryContext.Select || query.Context.principalScopes === undefined) return;
    collectingReads()?.scopedByPrincipal();
  }
}

// The Orm resolves its result cache once, at the end of its boot: a subclass imported after that is consulted only once
// resolved, and until then no select would reach any cache.
DI.get(Orm)?.Container.resolve(QueryResultCache);
