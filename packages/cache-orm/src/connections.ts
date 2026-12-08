import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { cacheOrmSettings } from './config.js';
import { cacheableEntries } from './registry.js';

/** The connection of cache.orm.tagLog.connection, where an invalidation outside a write is logged. */
export function tagLogDriver(): OrmDriver | undefined {
  return DI.get(Orm)?.Connections.get(cacheOrmSettings().tagLog.connection);
}

/** Every connection that holds a log: the tag log connection and that of every cacheable model, each driver once. */
export function logDrivers(): OrmDriver[] {
  const orm = DI.get(Orm);
  if (!orm) return [];
  const names = new Set([cacheOrmSettings().tagLog.connection, ...cacheableEntries().map((entry) => entry.connection)]);
  const drivers = new Set<OrmDriver>();
  for (const name of names) {
    const driver = orm.Connections.get(name);
    if (driver !== undefined) drivers.add(driver);
  }
  return [...drivers];
}
