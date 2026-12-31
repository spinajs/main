import { Autoinject, Injectable } from '@spinajs/di';
import { QueryBuilder, QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import { CacheableModels } from './cacheable-models.js';
import { portCheck } from './port.js';
import { WriteTagPublisher } from './publish.js';
import { blindTags } from './tags.js';
import { rowsAffected, writeTags } from './write-tags.js';

/** Turns every executed write to a cacheable model's table into tag bumps. Before a statement it throws only CacheUnlistedModel; after it, only CacheTagLogWriteFailed. */
@Injectable(QueryMiddleware)
export class CacheInvalidationMiddleware extends QueryMiddleware {
  // First of the after hooks: one that throws later must not keep an autocommitted write from invalidating.
  public order = -1000;

  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Autoinject(WriteTagPublisher)
  protected Publisher: WriteTagPublisher;

  // A lookup by key of a model with a ttl asks for nothing, so this is the one place that sees it when the ORM skips the cache.
  // Reading Any before every statement builds the per-Orm index at the first one, so an unlisted cacheable class fails it.
  public beforeQueryExecution(query: QueryBuilder): void {
    if (!this.Models.Any) return;
    if (query instanceof SelectQueryBuilder && query.Context.cache === undefined && this.Models.of(query.Model)?.ttl !== undefined) portCheck.check(query.Container);
  }

  public async afterQueryExecution(query: QueryBuilder, result: unknown): Promise<void> {
    if (!this.Models.Any || (await this.handedToCapture(query, result))) return;
    const tags = this.tagsOf(query, result);
    if (tags !== undefined) await this.Publisher.publish(query.Driver, tags);
  }

  private tagsOf(query: QueryBuilder, result: unknown): string[] | undefined {
    const entry = this.Models.ofWrite(query);
    if (entry === undefined) return undefined;
    try {
      return writeTags(entry, query, result);
    } catch (error) {
      this.Publisher.failed(error);
      return blindTags(entry);
    }
  }

  /**
   * True when CacheWriteObserver took the statement: it publishes the tags of the rows the capture reads after it. The
   * whole-table tags are queued for after the commit, for when its observe() never runs (a later after hook threw and the
   * caller committed anyway).
   */
  private async handedToCapture(query: QueryBuilder, result: unknown): Promise<boolean> {
    const taken = query.Context.cacheCapture;
    if (taken === undefined) return false;
    query.Context.cacheCapture = { ...taken, handed: true, affected: rowsAffected(result) };
    await query.Driver.Transactions.afterCommit(() => this.publishUnobserved(query));
    return true;
  }

  private async publishUnobserved(query: QueryBuilder): Promise<void> {
    const taken = query.Context.cacheCapture;
    if (taken === undefined) return;
    query.Context.cacheCapture = undefined;
    await this.Publisher.publish(query.Driver, blindTags(taken.entry));
  }
}
