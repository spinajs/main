import { trailConfig } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { Migration, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { OrmHistoryCoverage_2026_11_25_00_00_00 } from '@spinajs/orm-history';

import { AUTHZ_STATE_TRAIL } from '../names.js';

// FS_ACL_CONNECTION of @spinajs/authz-fs, as a literal: an application manifest lists these migrations for every
// application that installs this package, and the ORM imports this file to find them, also where the optional peer
// @spinajs/authz-fs is not installed. There no connection answers to the alias and both are skipped with a warning.
const FS_ACL_CONNECTION = 'authz-fs-acl';

/** Whether one of `names` (a connection name, an alias or `default`) points to `connection`. */
function isOneOf(connection: OrmDriver, ...names: string[]): boolean {
  const orm = DI.get(Orm);
  return names.some((name) => orm?.Connections.get(name)?.Options.Name === connection.Options.Name);
}

// An application's own migration may have put the table beside fs_acl already (orm-history's docs ask for a coverage
// subclass on every connection with a tracked model); creating it again would fail every migrate-up.
const holdsTable = (connection: OrmDriver, table: string): Promise<boolean> => connection.schema().tableExists(table);

/**
 * The authz-state trail table beside fs_acl: history events join the ACL write's transaction, so they land on the
 * connection of FsAclRecord. AuthzStateTrail_2026_11_25_01_00_00 creates it on the authz connection.
 */
@Migration(FS_ACL_CONNECTION)
export class FsAclStateTrail_2026_11_25_02_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return trailConfig(AUTHZ_STATE_TRAIL).table;
  }

  public override async up(connection: OrmDriver): Promise<void> {
    if (!isOneOf(connection, AUTHZ_CONNECTION) && !(await holdsTable(connection, this.table()))) await super.up(connection);
  }

  public override async down(connection: OrmDriver): Promise<void> {
    if (!isOneOf(connection, AUTHZ_CONNECTION)) await super.down(connection);
  }
}

/** `history_coverage` beside fs_acl; orm-history creates it on the default connection, authz-replay on the authz one. */
@Migration(FS_ACL_CONNECTION)
export class FsAclStateCoverage_2026_11_25_02_00_01 extends OrmHistoryCoverage_2026_11_25_00_00_00 {
  public override async up(connection: OrmDriver): Promise<void> {
    if (!isOneOf(connection, 'default', AUTHZ_CONNECTION) && !(await holdsTable(connection, 'history_coverage'))) await super.up(connection);
  }

  public override async down(connection: OrmDriver): Promise<void> {
    if (!isOneOf(connection, 'default', AUTHZ_CONNECTION)) await super.down(connection);
  }
}
