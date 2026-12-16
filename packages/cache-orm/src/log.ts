import { CACHE_METRICS } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { Log, Perf } from '@spinajs/log-common';

export type OrmCacheOp = 'get' | 'set' | 'refresh' | 'publish' | 'poll' | 'port' | 'capture';
export type OrmSkipReason = 'opaque' | 'untracked' | 'principal' | 'transaction';

/** The logger 'cache' when one is registered; a failed write is dropped, so a cache failure never becomes an error. */
export function cacheWarn(fields: Record<string, unknown>, message: string): void {
  try {
    if (DI.check(Log)) DI.resolve(Log, ['cache']).warn(fields, message);
  } catch {
    return;
  }
}

function consequence(op: OrmCacheOp): string {
  switch (op) {
    case 'publish':
      return 'entries that read the written rows may stay until their TTL';
    case 'capture':
      return 'the write bumps the whole table';
    case 'poll':
      return 'the next poll reads the log again';
    default:
      return 'the statement runs as if nothing were cached';
  }
}

/** A failure that never fails the statement: counted and logged with what it costs. */
export function cacheFailed(cache: string | undefined, op: OrmCacheOp, error: unknown): void {
  Perf.count(CACHE_METRICS.error, 1, { ...(cache === undefined ? {} : { cache }), layer: 'orm', op });
  cacheWarn({ cache, op, error }, `cache-orm: ${op} failed; ${consequence(op)}`);
}

export function cacheSkipped(cache: string, reason: OrmSkipReason): void {
  Perf.count(CACHE_METRICS.skip, 1, { cache, layer: 'orm', reason });
}
