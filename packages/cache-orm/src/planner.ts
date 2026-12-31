import { isDeepStrictEqual } from 'node:util';
import { CACHE_METRICS, DEFAULT_CACHE } from '@spinajs/cache';
import type { CacheOptions } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { extractModelDescriptor, populatedFrom } from '@spinajs/orm';
import type { SelectQueryBuilder } from '@spinajs/orm';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry, ReadTags } from './cacheable-models.js';
import type { OpaquePolicy } from './config.js';
import { CacheOpaqueStatement, CacheUnlistedModel, CacheUntrackedTable } from './errors.js';
import type { CacheQueryMark } from './query.js';
import { readSet } from './read-set.js';
import type { ReadSet } from './read-set.js';

/** How one select is cached: its cache, the options of its entry and the tracked tables it reads. */
export interface StatementPlan {
  readonly cache: string;
  readonly options: CacheOptions;
  readonly tables: readonly string[];
}

export type OrmSkipReason = 'opaque' | 'untracked' | 'principal' | 'transaction';

// Tags hold the values of the entry's model. A select without a model, or through another model of the table, may
// compare a converted column with another spelling, so such a column names no partition.
function partitionsOf(entry: CacheableEntry | undefined, query: SelectQueryBuilder): readonly string[] {
  if (entry === undefined) return [];
  const own = extractModelDescriptor(query.Model)?.Converters;
  return entry.partitionBy.filter((column) => isDeepStrictEqual(own?.get(column), entry.descriptor.Converters.get(column)));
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

/** The errors of `.cache()` that fail the statement; any other failure of the cache leaves it uncached. */
const isRefusal = (error: unknown): boolean => error instanceof CacheOpaqueStatement || error instanceof CacheUntrackedTable || error instanceof CacheUnlistedModel;

/** Decides how a select is cached, or why not. */
@Singleton()
@Injectable()
export class SelectCachePlanner {
  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Config('cache.orm.onOpaque')
  protected OnOpaque: OpaquePolicy;

  @Logger('cache')
  protected Log: Log;

  /** The plan of a select, undefined when it consults no cache or planning fails; throws the refusals only. */
  public plan(query: SelectQueryBuilder): StatementPlan | undefined {
    try {
      return this.planStatement(query);
    } catch (error) {
      if (isRefusal(error)) throw error;
      Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'get' });
      this.Log.warn({ op: 'get', error }, 'cache-orm: get failed; the statement runs as if nothing were cached');
      return undefined;
    }
  }

  /** The read set with the declared partitions, never undefined, so an undeclared column never becomes a `part` read. */
  public describe(query: SelectQueryBuilder): ReadSet {
    return readSet(query, { partitions: (table) => partitionsOf(this.Models.ofTable(table), query) });
  }

  /** Counts a select that `.cache()` covers and that runs uncached. */
  public skipped(cache: string, reason: OrmSkipReason): void {
    Perf.count(CACHE_METRICS.skip, 1, { cache, layer: 'orm', reason });
  }

  private planStatement(query: SelectQueryBuilder): StatementPlan | undefined {
    const own = query.Context.cache;
    if (own !== undefined) return this.planAsked(query, own);
    const inherited = inheritedMark(query);
    return inherited === undefined ? this.planRowLookup(query) : this.planInherited(query, inherited);
  }

  /** What the statement's own `.cache()` asked for. */
  private planAsked(query: SelectQueryBuilder, mark: CacheQueryMark): StatementPlan | undefined {
    const scopes = query.Context.principalScopes;
    if (scopes !== undefined) throw new CacheOpaqueStatement(principalMessage(mark.site, scopes));
    const { name, read, found } = this.reads(query, mark);
    if (found.untracked.length > 0) throw new CacheUntrackedTable(untrackedMessage(mark.site, found.untracked));
    const named = mark.tags ?? [];
    if (read.opaque && named.length === 0) {
      if (this.OnOpaque === 'throw') throw new CacheOpaqueStatement(opaqueMessage(mark.site, found.tables));
      this.skipped(name, 'opaque');
      return undefined;
    }
    return { cache: name, tables: found.tables, options: { ttl: mark.ttl, swr: mark.swr, tags: [...found.tags, ...named], consistency: mark.consistency, layer: 'orm' } };
  }

  /** A populate the author did not write never throws: what its parent may not cache runs uncached. */
  private planInherited(query: SelectQueryBuilder, mark: CacheQueryMark): StatementPlan | undefined {
    const { name, read, found } = this.reads(query, mark);
    const reason = inheritedRefusal(query, read, found.untracked);
    if (reason !== undefined) {
      this.skipped(name, reason);
      return undefined;
    }
    return { cache: name, tables: found.tables, options: { ttl: mark.ttl, swr: mark.swr, tags: found.tags, consistency: mark.consistency, layer: 'orm' } };
  }

  /** A lookup by primary key of a model declared with a ttl; anything else is silently not cached. */
  private planRowLookup(query: SelectQueryBuilder): StatementPlan | undefined {
    const entry = this.Models.of(query.Model);
    if (entry === undefined || entry.ttl === undefined || query.Context.principalScopes !== undefined) return undefined;
    const read = this.describe(query);
    if (read.opaque || read.tables.length !== 1 || read.tables[0].kind !== 'row') return undefined;
    const found = this.Models.readTags(read.tables);
    if (found.untracked.length > 0) return undefined;
    return { cache: entry.cache ?? DEFAULT_CACHE, tables: found.tables, options: { ttl: entry.ttl, tags: found.tags, layer: 'orm' } };
  }

  private reads(query: SelectQueryBuilder, mark: CacheQueryMark): { readonly name: string; readonly read: ReadSet; readonly found: ReadTags } {
    const read = this.describe(query);
    return { name: mark.cache ?? this.Models.of(query.Model)?.cache ?? DEFAULT_CACHE, read, found: this.Models.readTags(read.tables) };
  }
}
