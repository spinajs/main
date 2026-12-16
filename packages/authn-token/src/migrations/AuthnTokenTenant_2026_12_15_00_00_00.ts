import { OrmMigration, OrmDriver, Migration } from '@spinajs/orm';

const TABLE = 'rbac_access_tokens';

/** The tenant a token was created in, indexed for the revocation of a deleted tenant's tokens. */
@Migration('default')
export class AuthnTokenTenant_2026_12_15_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable(TABLE, (table) => {
      table.string('Tenant', 64);
    });

    await connection.index().table(TABLE).name('access_token_tenant_idx').columns(['Tenant']);
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}
