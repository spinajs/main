import { OrmMigration, OrmDriver, Migration } from '@spinajs/orm';

@Migration('default')
export class UpdateHooks_2026_12_08_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('hooked_article', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Title', 32).notNull();
      table.string('Subtitle', 32);
      table.string('Body', 32);
    });

    await connection.schema().createTable('versioned_article', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Title', 32).notNull();
      table.string('Body', 32);
      table.int('Version').notNull();
    });

    await connection.schema().createTable('stamped_article', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Title', 32).notNull();
      table.string('Body', 32);
      table.dateTime('UpdatedAt');
    });

    await connection.insert().into('hooked_article').values({ Id: 1, Title: 'tytul', Subtitle: 'podtytul', Body: 'tresc' });
    await connection.insert().into('versioned_article').values({ Id: 1, Title: 'tytul', Body: 'tresc', Version: 1 });
    await connection.insert().into('stamped_article').values({ Id: 1, Title: 'tytul', Body: 'tresc', UpdatedAt: '2020-01-01 00:00:00' });
  }

  public async down(_connection: OrmDriver): Promise<void> {}
}
