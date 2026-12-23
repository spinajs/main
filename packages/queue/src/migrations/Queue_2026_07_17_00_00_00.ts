import { OrmMigration, OrmDriver, Migration } from '@spinajs/orm';

/**
 * Widens `queue_jobs.Status` to the six states the code actually writes.
 * `retrying` / `dead` arrived with retry support (see index.ts) but the enum
 * was never widened, so strict-enum drivers reject or coerce them.
 *
 * NOT NULL and the 'created' default are restated deliberately: MySQL's MODIFY
 * COLUMN replaces the whole definition and silently drops anything omitted.
 */
@Migration('queue')
export class Queue_2026_07_17_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('queue_jobs', (table) => {
      // `.default().value('created')` returns the ColumnQueryBuilder, which has no
      // `.modify()` - that lives on AlterColumnQueryBuilder. So `.modify()` must be
      // called on the column builder itself, separately from the default.
      const status = table.enum('Status', ['error', 'success', 'created', 'executing', 'retrying', 'dead']).notNull();
      status.default().value('created');
      status.modify();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('queue_jobs', (table) => {
      const status = table.string('Status', 32).notNull();
      status.default().value('created');
      status.modify();
    });
  }
}
