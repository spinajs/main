import { Injectable } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { cacheFailed } from './log.js';
import { portCheck } from './port.js';
import { publishWriteTags } from './publish.js';
import { cacheableOf, hasCacheables } from './registry.js';
import { blindTags } from './tags.js';
import { writeTags, writtenEntry } from './write-tags.js';

function derive(query: QueryBuilder, result: unknown): string[] | undefined {
  try {
    return writeTags(query, result);
  } catch (error) {
    cacheFailed(undefined, 'publish', error);
    const entry = writtenEntry(query);
    return entry === undefined ? undefined : blindTags(entry);
  }
}

/** Turns every executed write to a cacheable model's table into tag bumps. Throws only CacheTagLogWriteFailed. */
@Injectable(QueryMiddleware)
export class CacheInvalidationMiddleware extends QueryMiddleware {
  // First of the after hooks: one that throws later must not keep an autocommitted write from invalidating.
  public order = -1000;

  public afterQueryCreation(_query: QueryBuilder): void {}

  // A lookup by key of a model with a ttl asks for nothing, so this is the one place that sees it when the ORM skips the cache.
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.Context.cache === undefined && cacheableOf(query.Model)?.ttl !== undefined) portCheck.check(query.Container);
  }

  public async afterQueryExecution(query: QueryBuilder, result: unknown): Promise<void> {
    if (!hasCacheables()) return;
    const tags = derive(query, result);
    if (tags !== undefined) await publishWriteTags(query.Driver, tags);
  }
}
