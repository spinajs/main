import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

// FS_ACL_CONNECTION of @spinajs/authz-fs, as a literal: an application manifest lists the fs migrations for every
// application that installs this package, and the ORM imports their files to find them, also where the optional peer
// @spinajs/authz-fs is not installed. There no connection answers to the alias and both are skipped with a warning.
export const FS_ACL_CONNECTION = 'authz-fs-acl';

/** Whether one of `names` (a connection name, an alias or `default`) points to `connection`. */
export function isOneOf(connection: OrmDriver, ...names: string[]): boolean {
  const orm = DI.get(Orm);
  return names.some((name) => orm?.Connections.get(name)?.Options.Name === connection.Options.Name);
}
