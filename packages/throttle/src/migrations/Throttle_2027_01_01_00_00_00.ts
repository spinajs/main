import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('default')
export class Throttle_2027_01_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('throttle', (table) => {
      table.string('k', 255).notNull().primaryKey();
      table.int('attempts').notNull();
      table.dateTime('last_attempt_at').notNull();
      table.dateTime('next_allowed_at').notNull();
    });
    await connection.index().table('throttle').name('throttle_last_attempt').columns(['last_attempt_at']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('throttle');
  }
}
