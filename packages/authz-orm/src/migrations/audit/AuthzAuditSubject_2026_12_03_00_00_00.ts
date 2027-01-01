import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AUDIT_CONNECTION, AUDIT_TABLE } from '../../audit/names.js';

/** The explained principal of an `explain` entry asked for by another principal. Null on other rows and on older ones. */
@Migration(AUDIT_CONNECTION)
export class AuthzAuditSubject_2026_12_03_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(AUDIT_TABLE, (table) => {
      table.string('subject', 100);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(AUDIT_TABLE, (table) => {
      table.dropColumn('subject');
    });
  }
}
