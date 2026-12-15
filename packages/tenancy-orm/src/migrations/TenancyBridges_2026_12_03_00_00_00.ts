import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { TENANCY_BRIDGES_TABLE, TENANCY_CONNECTION } from '../connection.js';

@Migration(TENANCY_CONNECTION)
export class TenancyBridges_2026_12_03_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable(TENANCY_BRIDGES_TABLE, (table) => {
      table.string('module', 255).primaryKey().notNull().exact();
      table.bigint('first_seen').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable(TENANCY_BRIDGES_TABLE);
  }
}
