import { CACHE_METRICS } from '@spinajs/cache';
import type { IContainer } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { QueryResultCache } from '@spinajs/orm';
import { cacheWarn } from './log.js';
import { OrmQueryResultCache } from './result-cache.js';

function nameOf(type: unknown): string {
  return typeof type === 'function' && type.name !== '' ? type.name : 'an unnamed class';
}

/** The ORM looks its result cache up with get(), which a class registered after the boot leaves empty. */
export class PortCheck {
  private readonly warned = new Set<string>();

  public check(container: IContainer): void {
    const port = container.get<QueryResultCache>(QueryResultCache);
    if (port instanceof OrmQueryResultCache) return;
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'port' });
    const name = port === null || port === undefined ? nameOf(container.getRegisteredTypes(QueryResultCache).at(-1)) : nameOf(port.constructor);
    if (this.warned.has(name)) return;
    this.warned.add(name);
    cacheWarn(
      { op: 'port', name },
      port === null || port === undefined
        ? `cache-orm: ${name} was registered as QueryResultCache after the Orm booted and hides the result cache it resolved, so every .cache() and every row lookup of a @Cacheable model runs uncached. Register one QueryResultCache, before the Orm boots`
        : `cache-orm: the ORM's result cache is ${name}, not OrmQueryResultCache, so .cache() and the row lookups of @Cacheable models run without @spinajs/cache-orm`,
    );
  }
}

/** @internal */
export const portCheck = new PortCheck();
