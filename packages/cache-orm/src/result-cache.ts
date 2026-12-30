import { isDeepStrictEqual } from 'node:util';
import { CacheConfigError, CacheKeys, CacheService, DEFAULT_CACHE } from '@spinajs/cache';
import type { Cache, CacheMiss, CacheOptions } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, LazyInject } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { QueryResultCache, extractModelDescriptor, populatedFrom } from '@spinajs/orm';
import type { ICompilerOutput, ResultCacheMiss, SelectQueryBuilder } from '@spinajs/orm';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry } from './cacheable-models.js';
import { cacheOrmSettings } from './config.js';
import { CacheOpaqueStatement, CacheUnlistedModel, CacheUntrackedTable } from './errors.js';
import { cacheFailed, cacheSkipped } from './log.js';
import type { OrmSkipReason } from './log.js';
import type { CacheQueryMark } from './query.js';
import { readSet } from './read-set.js';
import type { ReadSet } from './read-set.js';
import { RecentBumps } from './recent.js';
import { statementKey } from './statement-key.js';

/** How one select is cached: its cache, the options of its entry and the tracked tables it reads. */
export interface StatementPlan {
  readonly cache: string;
  readonly options: CacheOptions;
  readonly tables: readonly string[];
}

// Tags hold the values of the entry's model. A select without a model, or through another model of the table, may
// compare a converted column with another spelling, so such a column names no partition.
function partitionsOf(entry: CacheableEntry | undefined, query: SelectQueryBuilder): readonly string[] {
  if (entry === undefined) return [];
  const own = extractModelDescriptor(query.Model)?.Converters;
  return entry.partitionBy.filter((column) => isDeepStrictEqual(own?.get(column), entry.descriptor.Converters.get(column)));
}

/** The read set with the declared partitions, never undefined, so an undeclared column never becomes a `part` read. */
export function describeReads(models: CacheableModels, query: SelectQueryBuilder): ReadSet {
  return readSet(query, { partitions: (table) => partitionsOf(models.ofTable(table), query) });
}

const quoted = (tables: readonly string[]): string => tables.map((table) => `'${table}'`).join(', ');

function untrackedMessage(site: string, tables: readonly string[]): string {
  const verb = tables.length === 1 ? 'is' : 'are';
  return `.cache() at ${site}: ${quoted(tables)} ${verb} not the table of a cacheable model, so a write there would not invalidate the entry. Declare its model with @Cacheable() or registerCacheable(Model)`;
}

function opaqueMessage(site: string, tables: readonly string[]): string {
  return `.cache() at ${site}: the statement on ${quoted(tables)} holds a raw fragment, a sub-select, a CTE or a relation callback, so what it reads cannot be described. Name the tags it depends on with .cache({ tags }), or set cache.orm.onOpaque to 'skip'`;
}

function principalMessage(site: string, sources: readonly string[]): string {
  return `.cache() at ${site}: the statement is filtered for the current user by ${sources.join(', ')}. Such a statement cannot be cached, also not with tags. Remove .cache() from it`;
}

/** What the statement's own `.cache()` asked for. */
function planAsked(models: CacheableModels, query: SelectQueryBuilder, mark: CacheQueryMark): StatementPlan | undefined {
  const scopes = query.Context.principalScopes;
  if (scopes !== undefined) throw new CacheOpaqueStatement(principalMessage(mark.site, scopes));
  const name = mark.cache ?? models.of(query.Model)?.cache ?? DEFAULT_CACHE;
  const read = describeReads(models, query);
  const found = models.readTags(read.tables);
  if (found.untracked.length > 0) throw new CacheUntrackedTable(untrackedMessage(mark.site, found.untracked));
  const named = mark.tags ?? [];
  if (read.opaque && named.length === 0) {
    if (cacheOrmSettings().onOpaque === 'throw') throw new CacheOpaqueStatement(opaqueMessage(mark.site, found.tables));
    cacheSkipped(name, 'opaque');
    return undefined;
  }
  return { cache: name, tables: found.tables, options: { ttl: mark.ttl, swr: mark.swr, tags: [...found.tags, ...named], consistency: mark.consistency, layer: 'orm' } };
}

/** The nearest `.cache()` up the chain of selects that populated this one. */
function inheritedMark(query: SelectQueryBuilder): CacheQueryMark | undefined {
  for (let parent = populatedFrom(query); parent !== undefined; parent = populatedFrom(parent)) {
    const mark = parent.Context.cache;
    if (mark !== undefined) return mark;
  }
  return undefined;
}

function inheritedRefusal(query: SelectQueryBuilder, read: ReadSet, untracked: readonly string[]): OrmSkipReason | undefined {
  if (query.Context.principalScopes !== undefined) return 'principal';
  if (untracked.length > 0) return 'untracked';
  return read.opaque ? 'opaque' : undefined;
}

/** A populate the author did not write never throws: what its parent may not cache runs uncached. */
function planInherited(models: CacheableModels, query: SelectQueryBuilder, mark: CacheQueryMark): StatementPlan | undefined {
  const name = mark.cache ?? models.of(query.Model)?.cache ?? DEFAULT_CACHE;
  const read = describeReads(models, query);
  const found = models.readTags(read.tables);
  const reason = inheritedRefusal(query, read, found.untracked);
  if (reason !== undefined) {
    cacheSkipped(name, reason);
    return undefined;
  }
  return { cache: name, tables: found.tables, options: { ttl: mark.ttl, swr: mark.swr, tags: found.tags, consistency: mark.consistency, layer: 'orm' } };
}

/** A lookup by primary key of a model declared with a ttl; anything else is silently not cached. */
function planRowLookup(models: CacheableModels, query: SelectQueryBuilder): StatementPlan | undefined {
  const entry = models.of(query.Model);
  if (entry === undefined || entry.ttl === undefined || query.Context.principalScopes !== undefined) return undefined;
  const read = describeReads(models, query);
  if (read.opaque || read.tables.length !== 1 || read.tables[0].kind !== 'row') return undefined;
  const found = models.readTags(read.tables);
  if (found.untracked.length > 0) return undefined;
  return { cache: entry.cache ?? DEFAULT_CACHE, tables: found.tables, options: { ttl: entry.ttl, tags: found.tags, layer: 'orm' } };
}

/** The plan of a select, undefined when it consults no cache; throws the refusals. */
export function planStatement(query: SelectQueryBuilder): StatementPlan | undefined {
  const models = query.Container.resolve(CacheableModels);
  const own = query.Context.cache;
  if (own !== undefined) return planAsked(models, query, own);
  const inherited = inheritedMark(query);
  return inherited === undefined ? planRowLookup(models, query) : planInherited(models, query, inherited);
}

const isRows = (value: unknown): value is unknown[] => Array.isArray(value);

const isRefusal = (error: unknown): boolean => error instanceof CacheOpaqueStatement || error instanceof CacheUntrackedTable || error instanceof CacheUnlistedModel;

/** One execution's miss: the ORM hands it the driver's rows, so this package keeps nothing per builder. */
class MissedEntry implements ResultCacheMiss {
  constructor(
    private readonly miss: CacheMiss<unknown[]>,
    private readonly cacheName: string,
  ) {}

  public async store(rows: unknown[]): Promise<void> {
    try {
      // fill() serializes the rows before it first awaits, so the after hooks may change them in place afterwards.
      await this.miss.fill(rows);
    } catch (error) {
      cacheFailed(this.cacheName, 'set', error);
    }
  }
}

/**
 * The ORM's result cache port: every select that reaches the driver passes `lookup` after its before hooks. The ORM
 * passes no select inside a transaction; `transaction-rule.ts` counts those and keeps their refusals.
 */
@Injectable(QueryResultCache)
export class OrmQueryResultCache extends QueryResultCache {
  @Autoinject(CacheKeys)
  protected Keys: CacheKeys;

  @LazyInject(CacheService)
  protected Cache: CacheService | Promise<CacheService>;

  // Starts with the cache service, so it is read only after `await this.Cache`.
  @LazyInject(RecentBumps)
  protected Recent: RecentBumps;

  @Config('cache.orm.replicaGuardMs')
  protected ReplicaGuardMs: number;

  public async lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined> {
    let plan: StatementPlan | undefined;
    try {
      plan = planStatement(query);
    } catch (error) {
      if (isRefusal(error)) throw error;
      cacheFailed(undefined, 'get', error);
      return undefined;
    }
    if (plan === undefined) return undefined;
    try {
      return await this.read(query, compiled, plan);
    } catch (error) {
      if (error instanceof CacheConfigError) throw error;
      cacheFailed(plan.cache, 'get', error);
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
    return new MissedEntry(found, plan.cache);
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
      .catch((error: unknown) => cacheFailed(plan.cache, 'refresh', error));
  }
}
