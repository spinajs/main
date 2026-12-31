import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { Migration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { OrmHistoryCoverage_2026_11_25_00_00_00 } from '@spinajs/orm-history';

import { FS_ACL_CONNECTION, isOneOf } from '../../fs/acl-connection.js';
import { holdsTable } from '../../holds-table.js';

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
