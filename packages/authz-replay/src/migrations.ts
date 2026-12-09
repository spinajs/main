import { trailConfig } from '@spinajs/audit';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { Migration, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { OrmHistoryCoverage_2026_11_25_00_00_00 } from '@spinajs/orm-history';

import { AUTHZ_STATE_TRAIL } from './names.js';

// A table another migration made on this connection already (the application's own coverage subclass, which
// orm-history's docs ask for; the trail table beside fs_acl) is left alone: creating it again would fail every migrate-up.
export const holdsTable = (connection: OrmDriver, table: string): Promise<boolean> => connection.schema().tableExists(table);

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

// orm-history creates history_coverage on the default connection; an authz alias of it shares that table.
const isDefault = (connection: OrmDriver): boolean => DI.get(Orm)?.Connections.get('default') === connection;

/** `history_coverage` beside the trail table, for an authz connection that is not the default one and has none yet. */
@Migration(AUTHZ_CONNECTION)
export class AuthzStateCoverage_2026_11_25_01_00_01 extends OrmHistoryCoverage_2026_11_25_00_00_00 {
  public override async up(connection: OrmDriver): Promise<void> {
    if (!isDefault(connection) && !(await holdsTable(connection, 'history_coverage'))) await super.up(connection);
  }

  public override async down(connection: OrmDriver): Promise<void> {
    if (!isDefault(connection)) await super.down(connection);
  }
}
