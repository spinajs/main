import { Migration, OrmMigration } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { CACHE_TAG_LOG_TABLE, CacheTagLog } from '../tag-log.js';

/**
 * cache_tag_log on the default connection. A connection with other cacheable models gets it from an empty subclass:
 * `@Migration('reports') export class CacheTagLogReports_2026_11_17_00_00_01 extends CacheTagLog_2026_11_17_00_00_00 {}`.
 */
@Migration('default')
export class CacheTagLog_2026_11_17_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable(CACHE_TAG_LOG_TABLE, (table) => {
      table.bigint('seq').primaryKey().autoIncrement();
      // text: a tag cut to a column width would never match the entry that holds it. exact(): neither would one that lost
      // the characters a database default such as latin1 cannot hold.
      table.text('tag').notNull().exact();
      table.string('origin', 32).notNull();
      table.bigint('created_at').notNull();
    });
    await connection.index().table(CACHE_TAG_LOG_TABLE).name(`${CACHE_TAG_LOG_TABLE}_created_at`).columns(['created_at']);
    // Writes of earlier migrations in this run found no log; without this they would keep skipping it for a poll interval.
    await connection.Transactions.afterCommit(() => connection.Container.get(CacheTagLog)?.created());
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable(CACHE_TAG_LOG_TABLE).ifExists();
  }
}
