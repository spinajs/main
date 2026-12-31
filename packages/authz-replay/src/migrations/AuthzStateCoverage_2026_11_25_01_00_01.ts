import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { Migration, Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { OrmHistoryCoverage_2026_11_25_00_00_00 } from '@spinajs/orm-history';

import { holdsTable } from '../holds-table.js';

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
