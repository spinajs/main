import type { TagBump } from '@spinajs/cache';
import type { OrmDriver } from '@spinajs/orm';

export const CACHE_TAG_LOG_TABLE = 'cache_tag_log';

export interface TagLogRow {
  readonly seq: number;
  readonly tag: string;
  readonly stamp: string;
  readonly origin: string;
  readonly createdAt: number;
}

/** A log row as the driver answers it; Postgres answers BIGINT as text. */
export function toTagLogRow(value: unknown): TagLogRow | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const seq = Number(Reflect.get(value, 'seq'));
  const createdAt = Number(Reflect.get(value, 'created_at'));
  const tag: unknown = Reflect.get(value, 'tag');
  const stamp: unknown = Reflect.get(value, 'stamp');
  const origin: unknown = Reflect.get(value, 'origin');
  if (!Number.isSafeInteger(seq) || typeof tag !== 'string' || typeof stamp !== 'string' || typeof origin !== 'string') return undefined;
  return { seq, tag, stamp, origin, createdAt };
}

export async function hasTagLog(driver: OrmDriver): Promise<boolean> {
  try {
    return (await driver.tableInfo(CACHE_TAG_LOG_TABLE)).length > 0;
  } catch {
    return false;
  }
}

/** One row per bump on `driver`; inside a transaction in scope it commits or rolls back with it. */
export async function appendTags(driver: OrmDriver, bumps: readonly TagBump[], origin: string, at: number): Promise<void> {
  await driver
    .insert()
    .into(CACHE_TAG_LOG_TABLE)
    .values(bumps.map((bump) => ({ tag: bump.tag, stamp: bump.version, origin, created_at: at })));
}
