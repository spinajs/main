import { trailConfig } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { Migration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { FS_ACL_CONNECTION, isOneOf } from '../../fs/acl-connection.js';
import { holdsTable } from '../../holds-table.js';
import { AUTHZ_STATE_TRAIL } from '../../names.js';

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
