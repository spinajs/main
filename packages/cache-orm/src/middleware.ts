import { Injectable } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { cacheFailed } from './log.js';
import { portCheck } from './port.js';
import { publishWriteTags } from './publish.js';
import { CacheableModels } from './cacheable-models.js';
import { blindTags } from './tags.js';
import { rowsAffected, writeTags, writtenEntry } from './write-tags.js';

function derive(query: QueryBuilder, result: unknown): string[] | undefined {
  try {
    return writeTags(query, result);
  } catch (error) {
    cacheFailed(undefined, 'publish', error);
    const entry = writtenEntry(query);
    return entry === undefined ? undefined : blindTags(entry);
  }
}

/**
 * True when CacheWriteObserver took the statement: it publishes the tags of the rows the capture reads after it. The
 * whole-table tags are queued for after the commit, for when its observe() never runs (a later after hook threw and the
 * caller committed anyway).
 */
async function handedToCapture(query: QueryBuilder, result: unknown): Promise<boolean> {
  const taken = query.Context.cacheCapture;
  if (taken === undefined) return false;
  query.Context.cacheCapture = { ...taken, handed: true, affected: rowsAffected(result) };
  await query.Driver.Transactions.afterCommit(() => publishUnobserved(query));
  return true;
}

async function publishUnobserved(query: QueryBuilder): Promise<void> {
  const taken = query.Context.cacheCapture;
  if (taken === undefined) return;
  query.Context.cacheCapture = undefined;
  await publishWriteTags(query.Driver, blindTags(taken.entry));
}

/** Turns every executed write to a cacheable model's table into tag bumps. Before a statement it throws only CacheUnlistedModel; after it, only CacheTagLogWriteFailed. */
@Injectable(QueryMiddleware)
export class CacheInvalidationMiddleware extends QueryMiddleware {
  // First of the after hooks: one that throws later must not keep an autocommitted write from invalidating.
  public order = -1000;

  // A lookup by key of a model with a ttl asks for nothing, so this is the one place that sees it when the ORM skips the cache.
  // Reading Any before every statement builds the per-Orm index at the first one, so an unlisted cacheable class fails it.
  public beforeQueryExecution(query: QueryBuilder): void {
    const models = query.Container.resolve(CacheableModels);
    if (!models.Any) return;
    if (query instanceof SelectQueryBuilder && query.Context.cache === undefined && models.of(query.Model)?.ttl !== undefined) portCheck.check(query.Container);
  }

  public async afterQueryExecution(query: QueryBuilder, result: unknown): Promise<void> {
    if (!query.Container.resolve(CacheableModels).Any || (await handedToCapture(query, result))) return;
    const tags = derive(query, result);
    if (tags !== undefined) await publishWriteTags(query.Driver, tags);
  }
}
