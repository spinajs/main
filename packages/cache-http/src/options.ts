import { InvalidArgument } from '@spinajs/exceptions';
import { FIELD_NAME_PATTERN } from '@spinajs/http';
import { isNonEmptyString, isPlainObject, isStringArray, parseDuration } from '@spinajs/util';

/** Who shares a stored reply: the principal that asked (default), every principal of the tenant, or everyone. */
export type ResponseCacheScope = 'principal' | 'tenant' | 'shared';

/** What a route keeps: its reply ('body', the default) or only the ETag of the reply ('validator'). */
export type ResponseCacheStore = 'body' | 'validator';

export interface ResponseCacheOptions {
  /** How long a stored reply is served: milliseconds or a duration such as '5m'; above 0, capped by cache.maxTtl. */
  readonly ttl: number | string;
  /** How long after `ttl` a stored reply is still served while one request runs the route again. */
  readonly swr?: number | string;
  readonly scope?: ResponseCacheScope;
  /** Required with scope 'tenant' or 'shared', refused otherwise: why the reply is the same for every caller who gets it. */
  readonly sharedBecause?: string;
  /** Request headers whose values are part of the key, besides the URL and Accept. */
  readonly vary?: readonly string[];
  /** Tags the reply depends on: invalidating one of them drops it. */
  readonly tags?: readonly string[];
  /** The named cache that keeps the replies (cache.caches.<name>); 'default' when absent. */
  readonly cache?: string;
  /** 'validator' keeps only the ETag of the reply; see docs/cache-http/01-tags-and-validators.md. */
  readonly store?: ResponseCacheStore;
}

export interface ResolvedResponseCacheOptions {
  readonly ttl: number | string;
  /** How long after `ttl` a stored reply is still served while one request runs the route again. */
  readonly swr?: number | string;
  readonly scope: ResponseCacheScope;
  /** Trimmed; present exactly when the scope is 'tenant' or 'shared'. */
  readonly sharedBecause?: string;
  /** Lower case, once each, sorted. */
  readonly vary: readonly string[];
  readonly tags: readonly string[];
  readonly cache: string;
  /** Absent means 'body'. */
  readonly store?: ResponseCacheStore;
}

const OPTIONS: ReadonlySet<string> = new Set(['ttl', 'swr', 'scope', 'sharedBecause', 'vary', 'tags', 'cache', 'store']);
const SCOPES: ReadonlySet<unknown> = new Set(['principal', 'tenant', 'shared']);

function texts(value: unknown, option: string): string[] {
  if (value === undefined) return [];
  if (isStringArray(value, { nonEmpty: true })) return value;
  throw new InvalidArgument(`@ResponseCache ${option} must be a list of non-empty strings, got ${JSON.stringify(value)}`);
}

/** undefined for a value that is neither a number nor text; throws for one that is no duration. */
function milliseconds(value: unknown, option: string): number | undefined {
  return typeof value === 'number' || typeof value === 'string' ? parseDuration(value, `@ResponseCache ${option}`) : undefined;
}

function storeOf(store: unknown): { store?: ResponseCacheStore } {
  if (store === undefined) return {};
  if (store === 'body' || store === 'validator') return { store };
  throw new InvalidArgument(`@ResponseCache store must be 'body' or 'validator', got ${JSON.stringify(store)}`);
}

/** The trimmed reason of a tenant or shared scope; a wider scope without one, or a reason on the default scope, throws. */
function sharedReason(scope: ResponseCacheScope, given: unknown): string | undefined {
  if (scope === 'principal') {
    if (given !== undefined) throw new InvalidArgument("@ResponseCache sharedBecause goes with scope 'tenant' or 'shared'");
    return undefined;
  }
  const reason = typeof given === 'string' ? given.trim() : '';
  if (reason === '') {
    throw new InvalidArgument(`@ResponseCache scope '${scope}' gives one stored reply to many callers: say why it is the same for all of them, for example sharedBecause: 'the price list is public'`);
  }
  return reason;
}

function varyNames(value: unknown): string[] {
  const names = texts(value, 'vary').map((name) => name.toLowerCase());
  if (names.some((name) => name === '*' || !FIELD_NAME_PATTERN.test(name))) {
    throw new InvalidArgument(`@ResponseCache vary must be a list of request header names, got ${JSON.stringify(value)}`);
  }
  return [...new Set(names)].sort();
}

function checked(options: ResponseCacheOptions): ResolvedResponseCacheOptions {
  const given: unknown = options;
  if (!isPlainObject(given)) {
    throw new InvalidArgument(`@ResponseCache options must be an object, got ${JSON.stringify(given)}`);
  }
  const unknown = Object.keys(given).filter((name) => !OPTIONS.has(name));
  if (unknown.length > 0) {
    throw new InvalidArgument(`@ResponseCache has no option ${unknown.join(', ')}`);
  }
  const { ttl, swr, scope = 'principal', cache = 'default' } = options;
  if ((milliseconds(ttl, 'ttl') ?? 0) <= 0) {
    throw new InvalidArgument(`@ResponseCache ttl must be a duration above 0 such as '5m', got ${JSON.stringify(ttl)}`);
  }
  if (swr !== undefined && milliseconds(swr, 'swr') === undefined) {
    throw new InvalidArgument(`@ResponseCache swr must be a duration such as '1m', got ${JSON.stringify(swr)}`);
  }
  if (!SCOPES.has(scope)) {
    throw new InvalidArgument(`@ResponseCache scope must be 'principal', 'tenant' or 'shared', got ${JSON.stringify(scope)}`);
  }
  const sharedBecause = sharedReason(scope, options.sharedBecause);
  const vary = varyNames(options.vary);
  if (!isNonEmptyString(cache)) {
    throw new InvalidArgument(`@ResponseCache cache must be the name of a cache, got ${JSON.stringify(cache)}`);
  }
  return Object.freeze({ ttl, ...(swr === undefined ? {} : { swr }), ...storeOf(options.store), scope, ...(sharedBecause === undefined ? {} : { sharedBecause }), vary, tags: texts(options.tags, 'tags'), cache });
}

/** The checked options with their defaults. Throws InvalidArgument for a wrong one; `route` is named in its message. */
export function resolveResponseCacheOptions(options: ResponseCacheOptions, route?: string): ResolvedResponseCacheOptions {
  try {
    return checked(options);
  } catch (err) {
    if (route === undefined || !(err instanceof InvalidArgument)) throw err;
    throw new InvalidArgument(`${route}: ${err.message}`, err.fieldName, err.errorCode, err);
  }
}
