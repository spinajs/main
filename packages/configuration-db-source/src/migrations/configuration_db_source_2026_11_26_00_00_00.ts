import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

/**
 * `Scope`: 'shared' for a row of the shared configuration, a branch name (`region:eu`) for a row of that branch. A slug is
 * unique per scope. Not '': the ORM refuses a model write while a required column holds ''. 100 characters: a branch
 * name has at most 97 (BRANCH_NAME_PATTERN), so the database never cuts one into another name.
 */
@Migration('default')
export class configuration_db_source_2026_11_26_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('configuration', (table) => {
      table.string('Scope', 100).notNull().default().value('shared');
    });
    await connection.index().drop().name('configuration_unique_slug').table('configuration');
    await connection.index().unique().table('configuration').name('configuration_unique_slug_scope').columns(['Slug', 'Scope']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.del().from('configuration').where('Scope', '!=', 'shared');
    await connection.index().drop().name('configuration_unique_slug_scope').table('configuration');
    await connection.schema().alterTable('configuration', (table) => {
      table.dropColumn('Scope');
    });
    await connection.index().unique().table('configuration').name('configuration_unique_slug').columns(['Slug']);
  }
}
