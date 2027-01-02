import { NotSupported } from '@spinajs/exceptions';
import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

const TABLE = 'custom_field_definitions';

/** A tenant column on the definitions, nullable because rows can exist before it, and a field key unique per tenant. */
@Migration('default')
export class TenancyCustomFields_2027_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(TABLE, (table) => {
      table.string('tenant_id', 64).exact();
    });
    await connection.index().table(TABLE).name('custom_field_definitions_entity_key').drop();
    await connection.index().unique().table(TABLE).name('custom_field_definitions_tenant_entity_key').columns(['tenant_id', 'Entity', 'Key']);
  }

  public down(): Promise<void> {
    return Promise.reject(new NotSupported('TenancyCustomFields migration cannot be undone: two tenants may hold the same field key'));
  }
}
