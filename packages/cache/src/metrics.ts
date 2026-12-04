/** Perf metric names of the cache. Labels: cache and layer on all; reason on skip; op on error. */
export const CACHE_METRICS = Object.freeze({
  hit: 'cache.hit',
  miss: 'cache.miss',
  stale: 'cache.stale',
  store: 'cache.store',
  skip: 'cache.skip',
  invalidate: 'cache.invalidate',
  error: 'cache.error',
  compute: 'cache.compute',
} as const);

export type CacheMetric = (typeof CACHE_METRICS)[keyof typeof CACHE_METRICS];
export type CacheSkipReason = 'scope' | 'breaker' | 'refused';
export type CacheErrorOp = 'get' | 'set' | 'delete' | 'versions' | 'bump' | 'decode' | 'refresh' | 'publish' | 'open';
