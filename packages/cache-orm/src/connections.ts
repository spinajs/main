import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { cacheOrmSettings } from './config.js';
import { CacheableModels } from './cacheable-models.js';

/**
 * The connection of cache.orm.tagLog.connection, where an invalidation outside a write is logged.
 * @internal
 */
export function tagLogDriver(): OrmDriver | undefined {
  return DI.get(Orm)?.Connections.get(cacheOrmSettings().tagLog.connection);
}

/**
 * The connections a log is declared for: the tag log connection and that of every cacheable model, each driver once.
 * @internal
 */
export function declaredLogDrivers(): Set<OrmDriver> {
  const orm = DI.get(Orm);
  const drivers = new Set<OrmDriver>();
  if (!orm) return drivers;
  const names = new Set([cacheOrmSettings().tagLog.connection, ...DI.resolve(CacheableModels).all().map((entry) => entry.connection)]);
  for (const name of names) {
    const driver = orm.Connections.get(name);
    if (driver !== undefined) drivers.add(driver);
  }
  return drivers;
}

/**
 * The declared connections, then every other one opened at boot, since a ConnectionRouter may send writes to any of them.
 * One added at run time is left out: a tenant's connection in schema mode writes to the log of its boot connection.
 * @internal
 */
export function logDrivers(): OrmDriver[] {
  const orm = DI.get(Orm);
  if (!orm) return [];
  return [...new Set([...declaredLogDrivers(), ...[...orm.Connections.values()].filter((driver) => !driver.Lifecycle.Deferred)])];
}
