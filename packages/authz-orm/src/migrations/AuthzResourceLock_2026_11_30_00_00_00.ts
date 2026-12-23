import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { AUTHZ_RESOURCE_LOCK_TABLE } from '../ancestors/table.js';

/**
 * authz_resource_lock: the rows writes of one subtree lock, so they wait for each other without locking application
 * rows. On the authz connection, as authz_resource_ancestor: the locks commit with the write.
 */
@Migration(AUTHZ_CONNECTION)
export class AuthzResourceLock_2026_11_30_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable(AUTHZ_RESOURCE_LOCK_TABLE, (table) => {
      table.string('resource_type', 64).notNull().primaryKey();
      table.string('resource_id', 64).notNull().primaryKey();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable(AUTHZ_RESOURCE_LOCK_TABLE).ifExists();
  }
}
