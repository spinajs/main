import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { QueryBuilder } from '@spinajs/orm';
import { cacheOption, checkedOptions, durationOption, listOption } from './options.js';

export interface CacheQueryOptions {
  /** Milliseconds or a duration such as '5m'; capped by cache.maxTtl. */
  readonly ttl: number | string;
  readonly swr?: number | string;
  /** Extra tags, also the way to cache a statement whose reads cannot be described. */
  readonly tags?: readonly string[];
  /** A cache of cache.caches; default the model's, else 'default'. */
  readonly cache?: string;
  readonly consistency?: 'eventual' | 'strict';
}

export interface CacheQueryMark extends CacheQueryOptions {
  /** The caller's source line, named by every refusal. */
  readonly site: string;
}

/** Is `B`: the second parameter keeps the merged declarations' type parameter in use. */
export type CachedQuery<B, _Row> = B;

declare module '@spinajs/orm' {
  interface BuilderContext {
    /** What `.cache()` asked for on this builder; a clone keeps it, a builder merged into another one does not hand it over. */
    cache?: CacheQueryMark;
  }
  interface ISelectQueryBuilder<T> {
    /**
     * Caches the rows of this select and of its populate selects.
     * @spinajs cache-query
     */
    cache(options: CacheQueryOptions): CachedQuery<this, T>;
  }
  interface SelectQueryBuilder<T> {
    /** @spinajs cache-query */
    cache(options: CacheQueryOptions): CachedQuery<this, T>;
  }
}

// Frames of this package and of the ORM are skipped, so the site is the caller's line.
const OWN_FRAME = /[\\/](?:@spinajs[\\/])?(?:cache-orm|orm)[\\/](?:lib|src)[\\/]/;

/** @internal */
export function callSite(stack: string = new Error().stack ?? ''): string {
  const frames = stack
    .split('\n')
    .slice(1)
    .map((line) => line.trim().replace(/^at /, ''));
  return frames.find((frame) => !OWN_FRAME.test(frame) && !frame.includes('node:internal')) ?? 'an unknown call site';
}

function consistency(value: unknown): 'eventual' | 'strict' | undefined {
  if (value === undefined || value === 'eventual' || value === 'strict') return value;
  throw new InvalidArgument(".cache(): consistency must be 'eventual' or 'strict'", 'consistency');
}

function checked(options: unknown): CacheQueryOptions {
  const where = '.cache()';
  const given = checkedOptions(where, options, ['ttl', 'swr', 'tags', 'cache', 'consistency']);
  return {
    ttl: durationOption(where, 'ttl', given.ttl, 'above 0'),
    swr: given.swr === undefined ? undefined : durationOption(where, 'swr', given.swr, 'at least 0'),
    tags: listOption(where, 'tags', 'non-empty strings', given.tags),
    cache: cacheOption(where, given.cache),
    consistency: consistency(given.consistency),
  };
}

/** @internal */
export function cacheMethod(this: QueryBuilder, options: CacheQueryOptions): QueryBuilder {
  this.Context.cache = { ...checked(options), site: callSite() };
  return this;
}

function mergedWhere(source: QueryBuilder): string {
  const execution = source.state().execution;
  if (execution.kind === 'merged' && execution.into !== 'join') return `in the populate callback of relation "${execution.relation.Name}", whose query`;
  return 'on a query that';
}

/**
 * `CacheSelectExtension.onMerge`: `.cache()` on a builder folded into another one is refused.
 * @internal
 */
export function refuseMergedCache(source: QueryBuilder): void {
  const asked = source.Context.cache;
  if (asked === undefined) return;
  throw new InvalidOperation(
    `.cache() at ${asked.site}: called ${mergedWhere(source)} is merged into another statement and never runs on its own, so the call would cache nothing. Call .cache() on the statement it is merged into`,
  );
}
