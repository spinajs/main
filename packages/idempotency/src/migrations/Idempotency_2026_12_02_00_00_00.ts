import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { IDEMPOTENCY_CONNECTION, IDEMPOTENCY_TABLE } from '../connection.js';

const TENANT_INDEX = '__idempotency_tenant';

/** The tenant a record was claimed in, so that a tenant's deletion removes its records. Rows claimed before stay NULL. */
@Migration(IDEMPOTENCY_CONNECTION)
export class Idempotency_2026_12_02_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(IDEMPOTENCY_TABLE, (t) => {
      t.string('Tenant', 64).exact();
    });
    await connection.index().table(IDEMPOTENCY_TABLE).name(TENANT_INDEX).columns(['Tenant']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    // SQLite refuses to drop an indexed column
    await connection.index().table(IDEMPOTENCY_TABLE).name(TENANT_INDEX).drop();
    await connection.schema().alterTable(IDEMPOTENCY_TABLE, (t) => {
      t.dropColumn('Tenant');
    });
  }
}
