import { CACHE_METRICS } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Log, Perf } from '@spinajs/log-common';

export type OrmCacheOp = 'get' | 'set' | 'refresh' | 'publish' | 'poll' | 'port';
export type OrmSkipReason = 'opaque' | 'untracked' | 'principal' | 'transaction';

/** The logger 'cache' when one is registered; a failed write is dropped, so a cache failure never becomes an error. */
export function cacheWarn(fields: Record<string, unknown>, message: string): void {
  try {
    if (DI.check(Log)) DI.resolve(Log, ['cache']).warn(fields, message);
  } catch {
    return;
  }
}

/** A failure the caller then reads as a miss: counted and logged. */
export function cacheFailed(cache: string | undefined, op: OrmCacheOp, error: unknown): void {
  Perf.count(CACHE_METRICS.error, 1, { ...(cache === undefined ? {} : { cache }), layer: 'orm', op });
  cacheWarn({ cache, op, error }, `cache-orm: ${op} failed; the statement runs as if nothing were cached`);
}

export function cacheSkipped(cache: string, reason: OrmSkipReason): void {
  Perf.count(CACHE_METRICS.skip, 1, { cache, layer: 'orm', reason });
}
