import { CacheConfigError, DEFAULT_CACHE, cache } from '@spinajs/cache';
import type { CacheMiss, CacheOptions } from '@spinajs/cache';
import { Injectable } from '@spinajs/di';
import { QueryResultCache } from '@spinajs/orm';
import type { ICompilerOutput, ResultCacheMiss, SelectQueryBuilder } from '@spinajs/orm';
import { CacheableModels } from './cacheable-models.js';
import { cacheOrmSettings } from './config.js';
import { CacheOpaqueStatement, CacheUnlistedModel, CacheUntrackedTable } from './errors.js';
import { cacheFailed, cacheSkipped } from './log.js';
import type { CacheQueryMark } from './query.js';
import { readSet } from './read-set.js';
import type { ReadSet } from './read-set.js';
import { statementKey } from './statement-key.js';

/** How one select is cached: its cache, the options of its entry and the tracked tables it reads. */
export interface StatementPlan {
  readonly cache: string;
  readonly options: CacheOptions;
  readonly tables: readonly string[];
}

/** The read set with the declared partitions, never undefined, so an undeclared column never becomes a `part` read. */
export function describeReads(models: CacheableModels, query: SelectQueryBuilder): ReadSet {
  return readSet(query, { partitions: (table) => models.ofTable(table)?.partitionBy ?? [] });
}

const quoted = (tables: readonly string[]): string => tables.map((table) => `'${table}'`).join(', ');

function untrackedMessage(site: string, tables: readonly string[]): string {
  const verb = tables.length === 1 ? 'is' : 'are';
  return `.cache() at ${site}: ${quoted(tables)} ${verb} not the table of a cacheable model, so a write there would not invalidate the entry. Declare its model with @Cacheable() or registerCacheable(Model)`;
}

function opaqueMessage(site: string, tables: readonly string[]): string {
  return `.cache() at ${site}: the statement on ${quoted(tables)} holds a raw fragment, a sub-select, a CTE or a relation callback, so what it reads cannot be described. Name the tags it depends on with .cache({ tags }), or set cache.orm.onOpaque to 'skip'`;
}

/** What the statement's own `.cache()` asked for. */
function planAsked(models: CacheableModels, query: SelectQueryBuilder, mark: CacheQueryMark): StatementPlan | undefined {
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

/** The plan of a select, undefined when it consults no cache; throws the refusals. */
export function planStatement(query: SelectQueryBuilder): StatementPlan | undefined {
  const mark = query.Context.cache;
  return mark === undefined ? undefined : planAsked(query.Container.resolve(CacheableModels), query, mark);
}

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

/** The ORM's result cache port: every select that reaches the driver passes `lookup` after its before hooks. */
@Injectable(QueryResultCache)
export class OrmQueryResultCache extends QueryResultCache {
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
    const key = statementKey(String(query.Driver.Options.Name), compiled, await query.Driver.sessionSettingsInScope());
    const found = await cache(plan.cache).lookup<unknown[]>(key, plan.options);
    if (found.hit) return Array.isArray(found.value) ? found.value : undefined;
    // lookup() read the tag versions before it answered and the ORM runs the driver only after this resolves, so a bump
    // while the select runs leaves the entry stored from its rows invalid.
    return new MissedEntry(found, plan.cache);
  }
}
