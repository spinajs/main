import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

/** Plan 2, K3: one row per (identity, provider); both tokens AES-256-GCM encrypted under authn.providerTokens.encryptionKey. */
@Migration('default')
export class AuthnProviderToken_2026_12_19_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('authn_provider_token', (table) => {
      table.string('identity', 100).notNull().primaryKey();
      table.string('provider', 64).notNull().primaryKey();
      table.string('subject', 255).notNull();
      table.text('access_enc');
      table.dateTime('access_expires_at');
      table.text('refresh_enc');
      table.string('key_id', 32).notNull();
      table.text('scopes').notNull();
      table.dateTime('revoked_at');
      table.string('revoked_reason', 64);
      table.int('version').notNull();
      table.dateTime('created_at').notNull();
      table.dateTime('updated_at').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('authn_provider_token');
  }
}
