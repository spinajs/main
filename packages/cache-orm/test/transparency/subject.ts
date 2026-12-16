import sinon from 'sinon';
import { CACHE_METRICS } from '@spinajs/cache';
import { InvalidOperation } from '@spinajs/exceptions';
import { Perf } from '@spinajs/log-common';
import type { ISelectQueryBuilder } from '@spinajs/orm';
import { TransparencyViolation } from '@spinajs/testing-orm/cache-transparency';
import type { CacheTransparencySubject } from '@spinajs/testing-orm/cache-transparency';
import { CacheOpaqueStatement, CacheUntrackedTable, registerCacheable } from '../../src/index.js';

/** `cache.*` of every transparency app: no tail poll runs on a timer. */
export const TRANSPARENCY_CACHE = { orm: { tagLog: { pollMs: 3_600_000 } } };

/** `@spinajs/cache-orm` as the suite of `@spinajs/testing-orm` drives it. Restore with `sinon.restore()`. */
export function cacheOrmSubject(): CacheTransparencySubject {
  const counted = sinon.spy(Perf, 'count');
  return {
    cache<Q extends ISelectQueryBuilder<unknown>>(query: Q, ttl: string): Q {
      return query.cache({ ttl });
    },
    declare(model, declaration) {
      registerCacheable(model, declaration);
    },
    refusal(error) {
      if (error instanceof CacheOpaqueStatement) return 'opaque';
      if (error instanceof CacheUntrackedTable) return 'untracked';
      return error instanceof InvalidOperation ? 'merged' : undefined;
    },
    hits: () => counted.getCalls().filter((call) => call.args[0] === CACHE_METRICS.hit).length,
  };
}

/** fast-check reports the property's error as the cause of its own, or inside its message. */
export function isViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error instanceof TransparencyViolation || error.message.includes('cache transparency:') || isViolation(error.cause);
}
