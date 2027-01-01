import { trailConfig } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { Migration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { holdsTable } from '../holds-table.js';
import { AUTHZ_STATE_TRAIL } from '../names.js';

/** The table of the authz-state trail on the authz connection, where the stores whose rows it records live. */
@Migration(AUTHZ_CONNECTION)
export class AuthzStateTrail_2026_11_25_01_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return trailConfig(AUTHZ_STATE_TRAIL).table;
  }

  public override async up(connection: OrmDriver): Promise<void> {
    if (!(await holdsTable(connection, this.table()))) await super.up(connection);
  }
}
