import type { OrmDriver } from '@spinajs/orm';
import { CACHE_TAG_LOG_TABLE, toTagLogRow } from '../../src/tag-log.js';
import type { TagLogRow } from '../../src/index.js';
import { mainDriver } from './app.js';

export async function logRows(driver: OrmDriver = mainDriver()): Promise<TagLogRow[]> {
  const rows: unknown = await driver.select<unknown[]>().from(CACHE_TAG_LOG_TABLE).orderBy('seq');
  return Array.isArray(rows) ? rows.map(toTagLogRow).filter((row): row is TagLogRow => row !== undefined) : [];
}

/** A row as another process appends it, with a sequence the test chooses. */
export async function appendForeign(seq: number, tag: string, createdAt: number = Date.now(), driver: OrmDriver = mainDriver()): Promise<void> {
  await driver.insert().into(CACHE_TAG_LOG_TABLE).values({ seq, tag, stamp: `s${seq}`, origin: 'elsewhere', created_at: createdAt });
}
