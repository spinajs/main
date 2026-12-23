import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { DECISION_LOG_TABLE } from '../../audit/decision-log-model.js';
import { AUDIT_CONNECTION } from '../../audit/names.js';

/** The tenant scope a decision was made in (`DecisionRecord.tenant`); null on older rows and with no tenant scope. */
@Migration(AUDIT_CONNECTION)
export class AuthzDecisionLogTenant_2026_11_26_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(DECISION_LOG_TABLE, (table) => {
      table.string('tenant', 64);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(DECISION_LOG_TABLE, (table) => {
      table.dropColumn('tenant');
    });
  }
}
