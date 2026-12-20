import { NotSupported } from '@spinajs/exceptions';
import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

const OTHER_TABLES = ['groups', 'team_invitations', 'team_invitation_uses'];

/**
 * Teams inside tenants: a tenant column on the four team tables, nullable because teams writes instances and the
 * tenancy middleware fills the column on every insert; a slug unique per tenant instead of globally.
 */
@Migration('default')
export class TeamsTenancy_2026_12_01_00_00_00 extends OrmMigration {
  // Transactions.schemaChange() may have to switch foreign keys off, which some engines allow only outside a transaction.
  public transaction = false;

  public async up(connection: OrmDriver): Promise<void> {
    await connection.Transactions.schemaChange(async () => {
      // First: on an engine whose DDL commits on its own (MySQL), a refusal here leaves nothing to repair by hand.
      await connection.schema().alterTable('teams', (table) => table.dropUnique(['slug']));
      await connection.schema().alterTable('teams', (table) => {
        table.string('tenant_id', 64);
      });
      for (const name of OTHER_TABLES) {
        await connection.schema().alterTable(name, (table) => {
          table.string('tenant_id', 64);
        });
        await connection.index().table(name).name(`${name}_tenant`).columns(['tenant_id']);
      }
      await connection.index().unique().table('teams').name('teams_tenant_slug').columns(['tenant_id', 'slug']);
    });
  }

  public down(): Promise<void> {
    return Promise.reject(new NotSupported('TeamsTenancy migration cannot be undone: two tenants may hold the same team slug'));
  }
}
