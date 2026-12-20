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

/** @internal */
export async function hasTagLog(driver: OrmDriver): Promise<boolean> {
  try {
    return (await driver.schema().tableInfo(CACHE_TAG_LOG_TABLE)).length > 0;
  } catch {
    return false;
  }
}

/**
 * One row per bump on `driver`; inside a transaction in scope it commits or rolls back with it.
 * @internal
 */
export async function appendTags(driver: OrmDriver, bumps: readonly TagBump[], origin: string, at: number): Promise<void> {
  await driver
    .insert()
    .into(CACHE_TAG_LOG_TABLE)
    .values(bumps.map((bump) => ({ tag: bump.tag, stamp: bump.version, origin, created_at: at })));
}

const COLUMNS = ['seq', 'tag', 'stamp', 'origin', 'created_at'];
// Far below every driver's limit on bound parameters.
const SEQS_PER_READ = 500;

const rowsOf = (rows: unknown): TagLogRow[] => (Array.isArray(rows) ? rows.map(toTagLogRow).filter((row): row is TagLogRow => row !== undefined) : []);

/** @internal */
export async function readAfter(driver: OrmDriver, after: number, limit: number): Promise<TagLogRow[]> {
  const rows: unknown = await driver.select<unknown[]>().from(CACHE_TAG_LOG_TABLE).columns(COLUMNS).onPrimary().where('seq', '>', after).orderBy('seq').take(limit);
  return rowsOf(rows);
}

/** @internal */
export async function readSeqs(driver: OrmDriver, seqs: readonly number[]): Promise<TagLogRow[]> {
  const found: TagLogRow[] = [];
  // spinajs-orm-ignore ORM102: the open gaps are read in chunks to stay under the driver's bound-parameter limit
  for (let i = 0; i < seqs.length; i += SEQS_PER_READ) {
    const rows: unknown = await driver.select<unknown[]>().from(CACHE_TAG_LOG_TABLE).columns(COLUMNS).onPrimary().whereIn('seq', seqs.slice(i, i + SEQS_PER_READ));
    found.push(...rowsOf(rows));
  }
  return found;
}

/**
 * The highest sequence created at or before `at`; 0 when there is none.
 * @internal
 */
export async function lastSeqBefore(driver: OrmDriver, at: number): Promise<number> {
  const rows: unknown = await driver.select<unknown[]>().from(CACHE_TAG_LOG_TABLE).columns(COLUMNS).onPrimary().where('created_at', '<=', at).orderByDescending('seq').take(1);
  return rowsOf(rows)[0]?.seq ?? 0;
}
