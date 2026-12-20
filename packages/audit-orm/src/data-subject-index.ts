import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { AUDIT_EVENT_TABLE } from './migration.js';

/**
 * Adds `<table>_data_subject (data_subject, seq)` to an existing trail table, unless the table has an index of that name
 * (an archive created by `AuditArchiveTableMigration` has it). For another trail table, extend it as
 * `AuditTrailTableMigration`: override `table()` and add `@Migration(connection)`.
 */
export class AuditDataSubjectIndexMigration extends OrmMigration {
  protected table(): string {
    return AUDIT_EVENT_TABLE;
  }

  public async up(connection: OrmDriver): Promise<void> {
    const name = this.table();
    const index = `${name}_data_subject`;
    if (connection.supportedFeatures().tableIndexes === true && (await connection.schema().tableIndexes(name)).some((i) => i.name === index)) return;
    await connection.index().table(name).name(index).columns(['data_subject', 'seq']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    const name = this.table();
    await connection.index().table(name).name(`${name}_data_subject`).drop();
  }
}

@Migration('default')
export class AuditEventDataSubject_2026_12_15_00_00_00 extends AuditDataSubjectIndexMigration {}
