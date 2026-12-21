import { parseDuration } from '@spinajs/cache';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { QueryBuilder } from '@spinajs/orm';
import { unique } from '@spinajs/util';
import { portCheck } from './port.js';
import { cacheTransactionRule } from './transaction-rule.js';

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

const OPTION_NAMES = new Set(['ttl', 'swr', 'tags', 'cache', 'consistency']);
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

function duration(value: unknown, field: string, minimum: 'above 0' | 'at least 0'): number | string {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new InvalidArgument(`.cache(): ${field} must be milliseconds or a duration such as '5m', got ${JSON.stringify(value)}`, field);
  }
  const ms = parseDuration(value, `.cache(): ${field}`);
  if (minimum === 'above 0' && !(ms > 0)) throw new InvalidArgument(`.cache(): ${field} must be above 0, got ${JSON.stringify(value)}`, field);
  return value;
}

function tagList(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((tag): tag is string => typeof tag === 'string' && tag !== '')) {
    throw new InvalidArgument('.cache(): tags must be a list of non-empty strings', 'tags');
  }
  return unique(value);
}

function cacheName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new InvalidArgument('.cache(): cache must be a cache name', 'cache');
  return value;
}

function consistency(value: unknown): 'eventual' | 'strict' | undefined {
  if (value === undefined || value === 'eventual' || value === 'strict') return value;
  throw new InvalidArgument(".cache(): consistency must be 'eventual' or 'strict'", 'consistency');
}

function checked(options: unknown): CacheQueryOptions {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new InvalidArgument('.cache(): options must be an object');
  for (const key of Object.keys(options)) {
    if (!OPTION_NAMES.has(key)) throw new InvalidArgument(`.cache(): unknown option '${key}'`);
  }
  const swr: unknown = Reflect.get(options, 'swr');
  return {
    ttl: duration(Reflect.get(options, 'ttl'), 'ttl', 'above 0'),
    swr: swr === undefined ? undefined : duration(swr, 'swr', 'at least 0'),
    tags: tagList(Reflect.get(options, 'tags')),
    cache: cacheName(Reflect.get(options, 'cache')),
    consistency: consistency(Reflect.get(options, 'consistency')),
  };
}

/** @internal */
export function cacheMethod(this: QueryBuilder, options: CacheQueryOptions): QueryBuilder {
  this.Context.cache = { ...checked(options), site: callSite() };
  portCheck.check(this.Container);
  this.attachMiddleware(cacheTransactionRule);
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
