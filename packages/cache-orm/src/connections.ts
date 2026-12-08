import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { cacheOrmSettings } from './config.js';

/** The connection of cache.orm.tagLog.connection, where an invalidation outside a write is logged. */
export function tagLogDriver(): OrmDriver | undefined {
  return DI.get(Orm)?.Connections.get(cacheOrmSettings().tagLog.connection);
}
