import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';
import { WORKFLOW_CONNECTION } from '../workflow-config.js';

/** The tenant an instance belongs to; null for an instance of no tenant, every instance started before this migration among them. */
@Migration(WORKFLOW_CONNECTION)
export class Workflow_2026_11_26_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('__workflow', (t) => {
      t.string('Tenant', 64).exact();
    });
    await connection.index().table('__workflow').name('__workflow_tenant').columns(['Tenant', 'Id']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.index().table('__workflow').name('__workflow_tenant').drop();
    await connection.schema().alterTable('__workflow', (t) => t.dropColumn('Tenant'));
  }
}
