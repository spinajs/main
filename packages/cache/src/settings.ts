import type { Configuration } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';
import { CacheStore } from './contracts.js';
import type { CacheConsistency, CacheSettings } from './contracts.js';
import { parseDuration } from '@spinajs/util';
import { CacheConfigError } from './errors.js';

export const DEFAULT_CACHE = 'default';

/** One entry of cache.caches as the schema fills it; the other keys belong to its store. */
export interface CacheEntryConfig {
  readonly store: string;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly consistency: CacheConsistency;
  readonly [key: string]: unknown;
}

interface CacheSection {
  readonly maxTtl: string | number;
  readonly ttlJitter: number;
  readonly breaker: { readonly failures: number; readonly resetAfter: string | number };
  readonly caches: Readonly<Partial<Record<string, CacheEntryConfig>>>;
}

export interface CacheConfig {
  readonly maxTtlMs: number;
  readonly ttlJitter: number;
  readonly breakerFailures: number;
  readonly breakerResetMs: number;
  readonly caches: Readonly<Partial<Record<string, CacheEntryConfig>>>;
}

/** Read once, when the CacheService resolves. */
export function readCacheConfig(configuration: Configuration): CacheConfig {
  const section = configuration.get<CacheSection>(['cache']);
  return {
    maxTtlMs: parseDuration(section.maxTtl, 'cache.maxTtl'),
    ttlJitter: section.ttlJitter,
    breakerFailures: section.breaker.failures,
    breakerResetMs: parseDuration(section.breaker.resetAfter, 'cache.breaker.resetAfter'),
    caches: section.caches,
  };
}

/** The schema always fills the entry of the cache `default`. */
export function cacheSettings(config: CacheConfig, name: string): CacheSettings {
  // Own keys only: a name such as 'constructor' must not find a member of Object.prototype.
  const entry = Object.entries(config.caches).find(([configured]) => configured === name)?.[1];
  if (entry === undefined) throw new CacheConfigError(`cache '${name}' is not configured; add it under cache.caches.${name}`);
  return {
    name,
    store: entry.store,
    maxEntries: entry.maxEntries,
    maxBytes: entry.maxBytes,
    maxTtlMs: config.maxTtlMs,
    consistency: entry.consistency,
    breakerFailures: config.breakerFailures,
    breakerResetMs: config.breakerResetMs,
    raw: entry,
  };
}

/** The CacheStore registered under `name`; every call gives a new instance (stores are `@NewInstance()`). */
export async function resolveStore(container: IContainer, name: string, path: string): Promise<CacheStore> {
  const registered = container.getRegisteredNames(CacheStore);
  if (!registered.includes(name)) {
    throw new CacheConfigError(`${path} '${name}': no CacheStore is registered under that name (registered: ${registered.join(', ') || 'none'})`);
  }
  return container.resolveNamed(CacheStore, name);
}
