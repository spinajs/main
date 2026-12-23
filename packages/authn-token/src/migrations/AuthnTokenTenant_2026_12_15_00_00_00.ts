import { OrmMigration, OrmDriver, Migration, OrmException } from '@spinajs/orm';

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

  public async down(connection: OrmDriver): Promise<void> {
    // Without its tenant a token is no longer confined to it.
    const bound = await connection.select().from(TABLE).columns(['Id']).whereNotNull('Tenant').take(1).asRaw<unknown[]>();
    if (bound.length > 0) {
      throw new OrmException(`AuthnTokenTenant_2026_12_15_00_00_00 cannot be reversed while ${TABLE} holds tokens bound to a tenant: delete them first`);
    }

    // SQLite refuses to drop an indexed column
    await connection.index().table(TABLE).name('access_token_tenant_idx').drop();
    await connection.schema().alterTable(TABLE, (table) => {
      table.dropColumn('Tenant');
    });
  }
}
