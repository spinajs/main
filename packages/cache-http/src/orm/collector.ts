import { AsyncLocalStorage } from 'node:async_hooks';
import { CacheableModels, OrmQueryResultCache } from '@spinajs/cache-orm';
import { Autoinject, Injectable } from '@spinajs/di';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { QueryContext, QueryMiddleware, QueryResultCache } from '@spinajs/orm';
import type { ICompilerOutput, QueryBuilder, ResultCacheMiss, SelectQueryBuilder } from '@spinajs/orm';
import type { CollectedRead, ResponseReads } from '../reads.js';

const UNCOMMITTED: CollectedRead = { tags: [], untracked: [], opaque: false, principalScoped: false, uncommitted: true };

/** The ORM result cache of `@spinajs/cache-orm` that also tells a collecting response what each select reads, before it runs. */
@Injectable(QueryResultCache)
export class ResponseReadCollector extends OrmQueryResultCache {
  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  /** `http` runs every action in this store, so it leads from a statement to its request. */
  @Autoinject(AsyncLocalStorage)
  protected Storage: AsyncLocalStorage<IActionLocalStoregeContext>;

  public override async lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined> {
    const reads = this.Storage.getStore()?.responseReads;
    if (reads !== undefined) await this.collect(reads, query);
    return super.lookup(query, compiled);
  }

  private async collect(reads: ResponseReads, query: SelectQueryBuilder): Promise<void> {
    let read: CollectedRead;
    try {
      read = this.describe(query);
    } catch {
      reads.fail();
      return;
    }
    // the versions are read before the rows: a write committed after them leaves the kept reply invalid, never stale
    await reads.record(read);
    // a lagging replica would answer rows older than the versions just read
    await this.guardReplica(query, read.tags);
  }

  private describe(query: SelectQueryBuilder): CollectedRead {
    const set = this.Planner.describe(query);
    const found = this.Models.readTags(set.tables);
    return {
      tags: found.tags,
      untracked: found.untracked,
      opaque: set.opaque,
      principalScoped: query.Context.principalScopes !== undefined,
      // the ORM consults no result cache inside a transaction: UnseenReadGuard records those selects
      uncommitted: false,
    };
  }
}

/** Counts the selects of a collecting request, so one that never reaches the result cache keeps nothing. */
@Injectable(QueryMiddleware)
export class UnseenReadGuard extends QueryMiddleware {
  @Autoinject(AsyncLocalStorage)
  protected Storage: AsyncLocalStorage<IActionLocalStoregeContext>;

  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    if (query.QueryContext !== QueryContext.Select) return;
    const reads = this.Storage.getStore()?.responseReads;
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
    this.Storage.getStore()?.responseReads?.scopedByPrincipal();
  }
}
