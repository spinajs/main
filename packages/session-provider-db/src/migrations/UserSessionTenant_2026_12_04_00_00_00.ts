import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

/** `Tenant` is the tenant a session is bound to, so a tenant's deletion finds its rows by index. */
@Migration('session-provider-connection')
export class UserSessionTenant_2026_12_04_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('user_sessions', (table) => {
      table.string('Tenant', 64);
    });

    await connection.index().table('user_sessions').name('user_sessions_tenant_idx').columns(['Tenant']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.index().table('user_sessions').name('user_sessions_tenant_idx').drop();
    await connection.schema().alterTable('user_sessions', (table) => {
      table.dropColumn('Tenant');
    });
  }
}
