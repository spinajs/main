import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

// FS_ACL_CONNECTION of @spinajs/authz-fs, as a literal: a directory scan imports the fs migrations without the ./fs
// entry and must not load that optional peer. Where no connection answers to the alias, both are skipped with a warning.
export const FS_ACL_CONNECTION = 'authz-fs-acl';

/** Whether one of `names` (a connection name, an alias or `default`) points to `connection`. */
export function isOneOf(connection: OrmDriver, ...names: string[]): boolean {
  const orm = DI.get(Orm);
  return names.some((name) => orm?.Connections.get(name)?.Options.Name === connection.Options.Name);
}
